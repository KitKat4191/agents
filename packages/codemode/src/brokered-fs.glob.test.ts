import assert from "node:assert/strict";
import { test } from "node:test";

import { BrokeredFileSystem } from "./brokered-fs.ts";
import { asker, ok } from "./fixtures.ts";

test("glob walks once with find, then keeps only what the pattern really matches", async () => {
	const { ask, calls } = asker({
		"process.run": () => ({
			...ok,
			stdout: ["/repo/src/a.ts", "/repo/src/deep/b.ts", "/repo/src/c.js", "", "__found__"].join(
				"\n",
			),
		}),
	});

	assert.deepEqual(await new BrokeredFileSystem(ask).glob("/repo/src/*.ts"), ["/repo/src/a.ts"]);
	assert.deepEqual(calls, [
		{
			op: "process.run",
			args: [
				[
					"sh",
					"-c",
					String.raw`find "$1" -path "$2"; printf "\n__found__"`,
					"sh",
					"/repo/src/",
					"/repo/src/*.ts",
				],
			],
		},
	]);
});

test("glob keeps what ** matches across directories", async () => {
	const { ask, calls } = asker({
		"process.run": () => ({
			...ok,
			stdout: ["/repo/src/a.ts", "/repo/src/deep/b.ts", "/repo/src/c.js", "", "__found__"].join(
				"\n",
			),
		}),
	});

	assert.deepEqual(await new BrokeredFileSystem(ask).glob("/repo/src/**/*.ts"), [
		"/repo/src/a.ts",
		"/repo/src/deep/b.ts",
	]);
	const argv = calls[0]?.args[0] as string[];

	assert.equal(argv[5], "/repo/src/*.ts");
});

test("glob with alternatives walks the prefix, since find cannot express them", async () => {
	const { ask, calls } = asker({
		"process.run": () => ({
			...ok,
			stdout: ["/repo/src/a.ts", "/repo/src/b.ts", "/repo/src/c.ts", "", "__found__"].join("\n"),
		}),
	});

	assert.deepEqual(await new BrokeredFileSystem(ask).glob("/repo/src/{a,c}.ts"), [
		"/repo/src/a.ts",
		"/repo/src/c.ts",
	]);
	assert.deepEqual(calls[0]?.args[0], [
		"sh",
		"-c",
		String.raw`find "$1"; printf "\n__found__"`,
		"sh",
		"/repo/src/",
	]);
});

test("glob refuses to answer from output the host cut short", async () => {
	const { ask } = asker({ "process.run": () => ({ ...ok, stdout: "/repo/src/a.ts\n" }) });

	await assert.rejects(() => new BrokeredFileSystem(ask).glob("/repo/src/**/*.ts"), {
		message:
			"the host cut the listing of /repo/src/ short; narrow the pattern /repo/src/**/*.ts to fewer paths",
	});
});
