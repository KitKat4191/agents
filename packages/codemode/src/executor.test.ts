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
import { stateProvider } from "./filesystems.ts";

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

test("renders a structured result as YAML", async () => {
	const { text, isError } = await run("export default async () => ({ a: 1, b: [2, 3], c: 'x' })");
	assert.equal(isError, false);
	assert.equal(text, "a: 1\nb:\n  - 2\n  - 3\nc: x\n");
});

test("leaves a plain string result bare", async () => {
	const { text } = await run(String.raw`export default async () => 'main\n'`);
	assert.equal(text, "main\n");
});

test("returns the value the default export returns", async () => {
	const { text, isError } = await run("export default async function () {\n\treturn 6 * 7;\n}");
	assert.equal(isError, false);
	assert.equal(text, "42");
});

test("calls helpers declared beside the default export", async () => {
	const { text } = await run(`function triple(value) {
	return value * 3;
}

export default async function () {
	return triple(14);
}`);
	assert.equal(text, "42");
});

test("reads a real file through a named import", async () => {
	const { text } = await run(`import { readFile } from "state";

export default async function () {
	return readFile({ path: ${quote(join(fixture, "alpha.txt"))} });
}`);
	assert.equal(text, "one\ntwo\nthree\n");
});

test("globs the real filesystem, absolute and sorted", async () => {
	const { text } = await run(`import { glob } from "state";

export default async function () {
	return glob({ pattern: ${quote(`${fixture}/**/*.txt`)} });
}`);
	assert.deepEqual(YAML.parse(text), [
		join(fixture, "alpha.txt"),
		join(fixture, "nested", "beta.txt"),
	]);
});

test("searches every matching file in one call", async () => {
	const { text } = await run(`import { searchFiles } from "state";

export default async function () {
	const hits = await searchFiles({ pattern: ${quote(`${fixture}/**/*.txt`)}, query: "two" });
	return hits
		.map((hit) => hit.path.slice(${fixture.length}) + ":" + hit.matches.map((match) => match.line).join(","))
		.join(" ");
}`);
	assert.equal(text, "/alpha.txt:2 /nested/beta.txt:1");
});

test("writes to real disk, creating parent directories", async () => {
	const target = join(fixture, "created", "gamma.txt");
	const { isError } = await run(`import { writeFile } from "state";

export default async function () {
	return writeFile({ path: ${quote(target)}, content: "written" });
}`);
	assert.equal(isError, false);
	assert.equal(await readFile(target, "utf8"), "written");
});

test("rewrites a tree transactionally in one call", async () => {
	const { text } = await run(`import { replaceInFiles } from "state";

export default async function () {
	const result = await replaceInFiles({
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
	const { text } = await run(`import { readFile } from "state";

export default async function () {
	return readFile({ path: ${quote(file)} });
}`);
	assert.equal(text, onDisk);
});

test("runs a shell command through the codemode module", async () => {
	const { text } = await run(`import { sh } from "codemode";

export default async function () {
	const out = await sh({ command: "echo hi" });
	return out.stdout.trim();
}`);
	assert.equal(text, "hi");
});

test("aggregates many capability calls into one small result", async () => {
	const { text } = await run(`import { glob, readFile } from "state";

export default async function () {
	const paths = await glob({ pattern: ${quote(`${here}/*.ts`)} });
	const bodies = await Promise.all(paths.map((path) => readFile({ path })));
	return { files: paths.length, bytes: bodies.reduce((total, body) => total + body.length, 0) > 0 };
}`);
	const parsed = YAML.parse(text) as { files: number; bytes: boolean };
	assert.equal(parsed.files > 0, true);
	assert.equal(parsed.bytes, true);
});

test("rejects a bare final expression", async () => {
	const { text, isError } = await run("6 * 7");
	assert.equal(isError, true);
	assert.equal(
		text,
		'Error: the code must be an ES module with a default export, e.g. "export default async function () { ... }"',
	);
});

test("rejects a default export that is not a function", async () => {
	const { text, isError } = await run("export default 42;");
	assert.equal(isError, true);
	assert.equal(text, "Error: the default export must be a function");
});

test("denies direct network access from inside the sandbox", async () => {
	const { text } = await run(`export default async function () {
	try {
		await fetch("https://example.com");
		return "reached the internet";
	} catch (error) {
		return error.message;
	}
}`);
	assert.ok(!text.includes("reached the internet"));
	assert.ok(text.includes("not permitted"));
});

test("denies direct filesystem access from inside the sandbox", async () => {
	const { text } = await run(`export default async function () {
	try {
		await import("node:fs");
		return "imported";
	} catch (error) {
		return error.message;
	}
}`);
	assert.ok(text.includes("No such module"));
});

test("state stays subject to operating system permissions", async () => {
	const { text } = await run(`import { readFile } from "state";

export default async function () {
	try {
		await readFile({ path: "/etc/shadow" });
		return "read it";
	} catch (error) {
		return error.message;
	}
}`);
	assert.ok(text.includes("EACCES"));
});

test("reports a thrown error as a tool error", async () => {
	const { text, isError } = await run(
		'export default async function () { throw new Error("boom"); }',
	);
	assert.equal(isError, true);
	assert.equal(text, "Error: boom");
});

test("enforces the configured timeout in the sandbox, leaving the runtime usable", async () => {
	const impatient = new Sandbox({ timeoutMs: 2000 });

	try {
		assert.deepEqual(
			await impatient.execute("export default async () => new Promise(() => {});", []),
			{
				error: "Execution timed out",
				logs: [],
			},
		);
		assert.deepEqual(await impatient.execute("export default async () => 7;", []), {
			result: 7,
			logs: [],
		});
	} finally {
		await impatient.dispose();
	}
});
