import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Sandbox, discard, fsProvider } from "codemode-sandbox";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { brotliCompressSync } from "node:zlib";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import YAML from "yaml";

import { codeServer } from "./server.ts";
import { answer, named } from "./reading.ts";

const here = import.meta.dirname;
const sandbox = new Sandbox({ timeoutMs: 30_000, providers: [fsProvider()] });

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
	await discard();
	await sandbox.dispose();
	await rm(fixture, { recursive: true });
});

async function run(code: string) {
	const outcome = await client.callTool({ name: "code", arguments: { code } });

	return { text: answer(outcome.content), content: outcome.content, isError: outcome.isError === true };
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
	const { text } = await run(`import { readFile } from "virtual:fs";

export default async function () {
	return readFile({ path: ${quote(join(fixture, "alpha.txt"))} });
}`);
	assert.equal(text, "one\ntwo\nthree\n");
});

test("globs the real filesystem, absolute and sorted", async () => {
	const { text } = await run(`import { glob } from "virtual:fs";

export default async function () {
	return glob({ pattern: ${quote(`${fixture}/**/*.txt`)} });
}`);
	assert.deepEqual(YAML.parse(text), [
		join(fixture, "alpha.txt"),
		join(fixture, "nested", "beta.txt"),
	]);
});

test("searches every matching file in one call", async () => {
	const { text } = await run(`import { searchFiles } from "virtual:fs";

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
	const { isError } = await run(`import { writeFile } from "virtual:fs";

export default async function () {
	return writeFile({ path: ${quote(target)}, content: "written" });
}`);
	assert.equal(isError, false);
	assert.equal(await readFile(target, "utf8"), "written");
});

test("rewrites a tree transactionally in one call", async () => {
	const { text } = await run(`import { replaceInFiles } from "virtual:fs";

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
	const { text } = await run(`import { readFile } from "virtual:fs";

export default async function () {
	return readFile({ path: ${quote(file)} });
}`);
	assert.equal(text, onDisk);
});

test("runs a shell command through the codemode module", async () => {
	const { text } = await run(`import { sh } from "virtual:codemode";

export default async function () {
	const out = await sh({ command: "echo hi" });
	return out.stdout.trim();
}`);
	assert.equal(text, "hi");
});

test("aggregates many capability calls into one small result", async () => {
	const { text } = await run(`import { glob, readFile } from "virtual:fs";

export default async function () {
	const paths = await glob({ pattern: ${quote(`${here}/*.ts`)} });
	const bodies = await Promise.all(paths.map((path) => readFile({ path })));
	return { files: paths.length, bytes: bodies.reduce((total, body) => total + body.length, 0) > 0 };
}`);
	const parsed = YAML.parse(text) as { files: number; bytes: boolean };
	assert.equal(parsed.files > 0, true);
	assert.equal(parsed.bytes, true);
});

/* A module answers with what it exports, so a value it wants back is a named export. */
test("answers with its named exports", async () => {
	const { text, isError } = await run("export const answer = 6 * 7;");
	assert.equal(isError, false);
	assert.equal(text, "42");
});

test("reaches the network only through the host, which answers every request", async () => {
	const server = createServer((request, response) => {
		response.writeHead(200, { "content-type": "application/json" });
		response.end(JSON.stringify({ path: request.url, method: request.method }));
	});

	await new Promise<void>((resolve) => {
		server.listen(0, "127.0.0.1", () => {
			resolve();
		});
	});

	const { port } = server.address() as { port: number };

	try {
		const { content, isError } = await run(
			`const response = await fetch("http://127.0.0.1:${port}/through-the-host");

export const status = response.status;
export const seen = await response.json();`,
		);
		const exported = named(content);

		assert.equal(isError, false);
		assert.equal(exported.status, "200");
		assert.deepEqual(YAML.parse(exported.seen ?? ""), { path: "/through-the-host", method: "GET" });
	} finally {
		server.close();
	}
});

/*
 * Not a regression test for the double-decode that a host proxy caused: local http does not
 * reproduce it, checked by breaking the fix on purpose. It checks that a compressed body arrives
 * readable, which is what workerd's own outbound is responsible for now.
 */
test("reads a compressed response", async () => {
	const payload = JSON.stringify({ compressed: true, size: "small" });
	const server = createServer((request, response) => {
		response.writeHead(200, { "content-type": "application/json", "content-encoding": "br" });
		response.end(brotliCompressSync(Buffer.from(payload)));
	});

	await new Promise<void>((resolve) => {
		server.listen(0, "127.0.0.1", () => {
			resolve();
		});
	});

	const { port } = server.address() as { port: number };

	try {
		const { text, isError } = await run(
			`const response = await fetch("http://127.0.0.1:${port}/gzipped");

export const seen = await response.json();`,
		);

		assert.equal(isError, false);
		assert.deepEqual(YAML.parse(text), { compressed: true, size: "small" });
	} finally {
		server.close();
	}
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
	const { text } = await run(`import { readFile } from "virtual:fs";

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
		const { timing: slow, ...timedOut } = await impatient.execute(
			"export default async () => new Promise(() => {});",
			[],
		);
		const { timing: quick, ...answered } = await impatient.execute(
			"export default async () => 7;",
			[],
		);

		assert.deepEqual(timedOut, { error: "Execution timed out", logs: [] });
		assert.deepEqual(answered, { result: 7, logs: [] });
		assert.equal(typeof slow?.total, "number");
		assert.equal(typeof quick?.prepared, "number");
	} finally {
		await impatient.dispose();
	}
});
