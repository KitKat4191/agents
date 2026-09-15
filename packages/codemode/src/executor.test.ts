import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import YAML from "yaml";

import { Sandbox } from "./executor.ts";
import { codeServer } from "./server.ts";
import { stateProvider } from "./state.ts";

const here = import.meta.dirname;
const sandbox = new Sandbox({ timeoutMs: 30_000, providers: [stateProvider()] });

const client = new Client({ name: "test", version: "1.0.0" });
const wrapped = await codeServer(sandbox);
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
await wrapped.connect(serverTransport);
await client.connect(clientTransport);

const fixture = await mkdtemp(join(tmpdir(), "codemode-state-"));
await writeFile(join(fixture, "alpha.txt"), "one\ntwo\nthree\n");
await mkdir(join(fixture, "nested"));
await writeFile(join(fixture, "nested", "beta.txt"), "two\n");

after(async () => {
	await sandbox.dispose();
	await rm(fixture, { recursive: true });
});

async function run(code: string) {
	const outcome = await client.callTool({ name: "code", arguments: { code } });
	const content = outcome.content as { text: string }[];
	return { text: content[0]?.text ?? "", isError: outcome.isError === true };
}

function quote(value: string) {
	return JSON.stringify(value);
}

test("exposes the code tool and the image probe", async () => {
	const { tools } = await client.listTools();
	assert.deepEqual(
		tools.map((tool) => tool.name),
		["code", "image"],
	);
});

test("marks the code tool always-loaded so tool search never defers it", async () => {
	const { tools } = await client.listTools();
	assert.deepEqual(tools[0]?._meta, { "anthropic/alwaysLoad": true });
});

test("declares both the shell capability and the state filesystem", async () => {
	const { tools } = await client.listTools();
	const text = String(tools[0]?.description ?? "");
	assert.ok(text.includes("declare const codemode"));
	assert.ok(text.includes("sh: (input: ShInput) => Promise<ShOutput>"));
	assert.ok(text.includes("declare const state"));
	assert.ok(text.includes("replaceInFiles(args:"));
});

test("renders a structured result as YAML", async () => {
	const { text, isError } = await run("async () => ({ a: 1, b: [2, 3], c: 'x' })");
	assert.equal(isError, false);
	assert.equal(text, "a: 1\nb:\n  - 2\n  - 3\nc: x\n");
});

test("leaves a plain string result bare", async () => {
	const { text } = await run(String.raw`async () => 'main\n'`);
	assert.equal(text, "main\n");
});

test("returns the value the code returns", async () => {
	const { text, isError } = await run("async () => 6 * 7");
	assert.equal(isError, false);
	assert.ok(String(text).includes("42"));
});

test("accepts a bare final expression", async () => {
	const { text } = await run("const a = 2;\na * 3");
	assert.ok(String(text).includes("6"));
});

test("reads a real file through state", async () => {
	const { text } = await run(
		`async () => state.readFile({ path: ${quote(join(fixture, "alpha.txt"))} })`,
	);
	assert.equal(text, "one\ntwo\nthree\n");
});

test("globs the real filesystem, absolute and sorted", async () => {
	const { text } = await run(
		`async () => state.glob({ pattern: ${quote(`${fixture}/**/*.txt`)} })`,
	);
	assert.deepEqual(YAML.parse(text), [
		join(fixture, "alpha.txt"),
		join(fixture, "nested", "beta.txt"),
	]);
});

test("searches every matching file in one call", async () => {
	const { text } = await run(`async () => {
		const hits = await state.searchFiles({ pattern: ${quote(`${fixture}/**/*.txt`)}, query: "two" });
		return hits
			.map((hit) => hit.path.slice(${fixture.length}) + ":" + hit.matches.map((match) => match.line).join(","))
			.join(" ");
	}`);
	assert.equal(text, "/alpha.txt:2 /nested/beta.txt:1");
});

test("writes to real disk, creating parent directories", async () => {
	const target = join(fixture, "created", "gamma.txt");
	const { isError } = await run(
		`async () => state.writeFile({ path: ${quote(target)}, content: "written" })`,
	);
	assert.equal(isError, false);
	assert.equal(await readFile(target, "utf8"), "written");
});

test("rewrites a tree transactionally in one call", async () => {
	const { text } = await run(`async () => {
		const result = await state.replaceInFiles({
			pattern: ${quote(`${fixture}/**/*.txt`)},
			search: "two",
			replacement: "TWO",
		});
		return result.files.map((file) => file.path.slice(${fixture.length}) + ":" + file.replaced).join(" ");
	}`);
	assert.equal(text, "/alpha.txt:1 /nested/beta.txt:1");
	assert.equal(await readFile(join(fixture, "alpha.txt"), "utf8"), "one\nTWO\nthree\n");
	assert.equal(await readFile(join(fixture, "nested", "beta.txt"), "utf8"), "TWO\n");
});

test("leaves a pretty-printed .json file unconverted when read", async () => {
	const file = `${here}/../../../.oxlintrc.json`;
	const onDisk = await readFile(file, "utf8");
	const { text } = await run(`async () => state.readFile({ path: ${quote(file)} })`);
	assert.equal(text, onDisk);
});

test("runs a shell command through a host capability", async () => {
	const { text } = await run(
		'async () => { const out = await codemode.sh({ command: "echo hi" }); return out.stdout.trim(); }',
	);
	assert.ok(String(text).includes("hi"));
});

test("aggregates many capability calls into one small result", async () => {
	const { text } = await run(`async () => {
		const paths = await state.glob({ pattern: ${quote(`${here}/*.ts`)} });
		const bodies = await Promise.all(paths.map((path) => state.readFile({ path })));
		return { files: paths.length, lines: bodies.reduce((total, body) => total + body.split("\\n").length, 0) > 0 };
	}`);
	assert.ok(String(text).includes("files"));
	assert.ok(String(text).includes("true"));
});

test("denies direct network access from inside the sandbox", async () => {
	const { text } = await run(
		'async () => { try { await fetch("https://example.com"); return "reached the internet"; } catch (error) { return error.message; } }',
	);
	assert.ok(!String(text).includes("reached the internet"));
	assert.ok(String(text).includes("not permitted"));
});

test("denies direct filesystem access from inside the sandbox", async () => {
	const { text } = await run(
		'async () => { try { await import("node:fs"); return "imported"; } catch (error) { return error.message; } }',
	);
	assert.ok(String(text).includes("No such module"));
});

test("state stays subject to operating system permissions", async () => {
	const { text } = await run(
		'async () => { try { await state.readFile({ path: "/etc/shadow" }); return "read it"; } catch (error) { return error.message; } }',
	);
	assert.ok(String(text).includes("EACCES"));
});

test("reports a thrown error as a tool error", async () => {
	const { text, isError } = await run('async () => { throw new Error("boom"); }');
	assert.equal(isError, true);
	assert.ok(String(text).includes("boom"));
});

test("enforces the configured timeout in the sandbox, leaving the runtime usable", async () => {
	const impatient = new Sandbox({ timeoutMs: 2000 });

	try {
		assert.deepEqual(await impatient.execute("await new Promise(() => {});", []), {
			error: "Execution timed out",
			logs: [],
		});
		assert.deepEqual(await impatient.execute("7", []), { result: 7, logs: [] });
	} finally {
		await impatient.dispose();
	}
});
