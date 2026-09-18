import assert from "node:assert/strict";
import { test } from "node:test";

import { BrokeredFileSystem } from "./brokered-fs.ts";
import { asker, ok } from "./fixtures.ts";

test("readFile crosses as fs.read", async () => {
	const { ask, calls } = asker({ "fs.read": () => "export default 42\n" });

	assert.equal(await new BrokeredFileSystem(ask).readFile("/repo/a.ts"), "export default 42\n");
	assert.deepEqual(calls, [{ op: "fs.read", args: ["/repo/a.ts"] }]);
});

test("writeFile crosses as fs.write, which creates the parent directories itself", async () => {
	const { ask, calls } = asker({ "fs.write": () => {} });

	await new BrokeredFileSystem(ask).writeFile("/repo/deep/a.ts", "body");

	assert.deepEqual(calls, [{ op: "fs.write", args: ["/repo/deep/a.ts", "body"] }]);
});

test("readdir lists the names, sorted", async () => {
	const { ask, calls } = asker({
		"fs.list": () => [
			{ name: "b.ts", kind: "file" as const, size: 1 },
			{ name: "a.ts", kind: "file" as const, size: 2 },
		],
	});

	assert.deepEqual(await new BrokeredFileSystem(ask).readdir("/repo"), ["a.ts", "b.ts"]);
	assert.deepEqual(calls, [{ op: "fs.list", args: ["/repo"] }]);
});

test("readdirWithFileTypes keeps each entry's kind", async () => {
	const { ask } = asker({
		"fs.list": () => [
			{ name: "src", kind: "dir" as const, size: 0 },
			{ name: "link", kind: "other" as const, size: 8 },
		],
	});

	assert.deepEqual(await new BrokeredFileSystem(ask).readdirWithFileTypes("/repo"), [
		{ name: "link", type: "symlink" },
		{ name: "src", type: "directory" },
	]);
});

test("stat maps the engine's shape to the filesystem's", async () => {
	const { ask } = asker({
		"fs.stat": () => ({ kind: "file" as const, size: 12, mtimeMs: 1_700_000_000_000 }),
	});

	assert.deepEqual(await new BrokeredFileSystem(ask).stat("/repo/a.ts"), {
		type: "file",
		size: 12,
		mtime: new Date(1_700_000_000_000),
	});
});

test("lstat reads the entry's own kind from its parent, and its time from stat", async () => {
	const { ask, calls } = asker({
		"fs.list": () => [{ name: "link", kind: "other" as const, size: 8 }],
		"fs.stat": () => ({ kind: "file" as const, size: 12, mtimeMs: 1_700_000_000_000 }),
	});

	assert.deepEqual(await new BrokeredFileSystem(ask).lstat("/repo/link"), {
		type: "symlink",
		size: 8,
		mtime: new Date(1_700_000_000_000),
	});
	assert.deepEqual(calls.map((call) => call.op), ["fs.list", "fs.stat"]);
});

test("lstat rejects a path its parent does not hold", async () => {
	const { ask } = asker({ "fs.list": () => [] });

	await assert.rejects(() => new BrokeredFileSystem(ask).lstat("/repo/gone.ts"), {
		message: "ENOENT: no such file or directory, lstat '/repo/gone.ts'",
	});
});

test("exists crosses as fs.exists", async () => {
	const { ask, calls } = asker({ "fs.exists": () => false });

	assert.equal(await new BrokeredFileSystem(ask).exists("/repo/gone.ts"), false);
	assert.deepEqual(calls, [{ op: "fs.exists", args: ["/repo/gone.ts"] }]);
});

test("the operations $.fs has no member for cross as the command that performs them", async () => {
	const { ask, calls } = asker({ "process.run": () => ok });
	const filesystem = new BrokeredFileSystem(ask);

	await filesystem.mkdir("/repo/build", { recursive: true });
	await filesystem.rm("/repo/build", { recursive: true, force: true });
	await filesystem.cp("/repo/a.ts", "/repo/b.ts", { recursive: true });
	await filesystem.mv("/repo/b.ts", "/repo/c.ts");
	await filesystem.symlink("/repo/c.ts", "/repo/link");

	assert.deepEqual(
		calls.map((call) => call.args[0]),
		[
			["mkdir", "-p", "/repo/build"],
			["rm", "-r", "-f", "/repo/build"],
			["cp", "-R", "/repo/a.ts", "/repo/b.ts"],
			["mv", "/repo/b.ts", "/repo/c.ts"],
			["ln", "-s", "/repo/c.ts", "/repo/link"],
		],
	);
});

test("mkdir without recursive does not pass -p", async () => {
	const { ask, calls } = asker({ "process.run": () => ok });

	await new BrokeredFileSystem(ask).mkdir("/repo/build");

	assert.deepEqual(calls[0]?.args[0], ["mkdir", "/repo/build"]);
});

test("a command that fails rejects with what it wrote to stderr", async () => {
	const { ask } = asker({
		"process.run": () => ({ exitCode: 1, stdout: "", stderr: "mv: cannot stat '/repo/b.ts'\n" }),
	});

	await assert.rejects(() => new BrokeredFileSystem(ask).mv("/repo/b.ts", "/repo/c.ts"), {
		message: "mv: cannot stat '/repo/b.ts'",
	});
});

test("a command that fails silently rejects naming the command and its status", async () => {
	const { ask } = asker({ "process.run": () => ({ exitCode: 3, stdout: "", stderr: "" }) });

	await assert.rejects(() => new BrokeredFileSystem(ask).mv("/repo/b.ts", "/repo/c.ts"), {
		message: "mv exited 3",
	});
});

test("readlink and realpath answer with the command's output, trimmed", async () => {
	const { ask, calls } = asker({
		"process.run": (argv: readonly string[]) => ({
			...ok,
			stdout: `${argv[0] === "readlink" ? "/repo/c.ts" : "/repo/real.ts"}\n`,
		}),
	});
	const filesystem = new BrokeredFileSystem(ask);

	assert.equal(await filesystem.readlink("/repo/link"), "/repo/c.ts");
	assert.equal(await filesystem.realpath("/repo/link"), "/repo/real.ts");
	assert.deepEqual(
		calls.map((call) => call.args[0]),
		[
			["readlink", "/repo/link"],
			["realpath", "/repo/link"],
		],
	);
});

test("bytes cross as base64 through a redirection, so no argument carries them", async () => {
	const { ask, calls } = asker({
		"process.run": () => ({ ...ok, stdout: "aGVsbG8=\n" }),
	});
	const filesystem = new BrokeredFileSystem(ask);

	assert.deepEqual(await filesystem.readFileBytes("/repo/a.bin"), new TextEncoder().encode("hello"));

	await filesystem.writeFileBytes("/repo/b.bin", new TextEncoder().encode("hello"));

	assert.deepEqual(calls, [
		{ op: "process.run", args: [["sh", "-c", 'base64 < "$1"', "sh", "/repo/a.bin"]] },
		{
			op: "process.run",
			args: [
				["sh", "-c", 'base64 -d > "$1"', "sh", "/repo/b.bin"],
				{ stdin: "aGVsbG8=" },
			],
		},
	]);
});

test("appendFile appends through a redirection rather than reading the file back", async () => {
	const { ask, calls } = asker({ "process.run": () => ok });

	await new BrokeredFileSystem(ask).appendFile("/repo/log.txt", "one more line\n");

	assert.deepEqual(calls, [
		{
			op: "process.run",
			args: [
				["sh", "-c", 'cat >> "$1"', "sh", "/repo/log.txt"],
				{ stdin: "one more line\n" },
			],
		},
	]);
});

test("resolvePath is answered here, so it crosses nothing", () => {
	const { ask, calls } = asker({});

	assert.equal(new BrokeredFileSystem(ask).resolvePath("/repo", "src/a.ts"), "/repo/src/a.ts");
	assert.deepEqual(calls, []);
});
