import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Sandbox, sandboxProvider, stateProvider } from "codemode-sandbox";
import assert from "node:assert/strict";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import YAML from "yaml";

import { codeServer } from "./server.ts";

const sandbox = new Sandbox({ timeoutMs: 30_000, providers: [stateProvider(), sandboxProvider()] });

const client = new Client({ name: "test", version: "1.0.0" });
const wrapped = await codeServer(sandbox);
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
await wrapped.connect(serverTransport);
await client.connect(clientTransport);

const scratch = await mkdtemp(join(tmpdir(), "codemode-bytes-"));

after(async () => {
	await sandbox.dispose();
	await rm(scratch, { recursive: true, force: true });
});

async function run(code: string) {
	const outcome = await client.callTool({ name: "code", arguments: { code } });
	const content = outcome.content as { text: string }[];
	return { text: content[0]?.text ?? "", isError: outcome.isError === true };
}

test("lists every importable module under /node_modules", async () => {
	const { text } = await run(`import { readdir } from "virtual:sandbox";

export default async function () {
	return (await readdir({ path: "/node_modules" })).sort();
}`);
	assert.deepEqual(YAML.parse(text), ["virtual:codemode", "virtual:sandbox", "virtual:state"]);
});

test("gives each module a package.json naming it", async () => {
	const { text } = await run(`import { readJson } from "virtual:sandbox";

export default async function () {
	return readJson({ path: "/node_modules/virtual:state/package.json" });
}`);
	assert.deepEqual(YAML.parse(text), {
		name: "virtual:state",
		description: "The host filesystem, under the permissions of the user running the server.",
		types: "index.d.ts",
	});
});

/* The declarations are the module's own: every name it exports is declared, and nothing else. */
test("declares every export of a module in its index.d.ts", async () => {
	const { text } = await run(`import * as state from "virtual:state";
import { readFile } from "virtual:sandbox";

export default async function () {
	const declarations = await readFile({ path: "/node_modules/virtual:state/index.d.ts" });
	const exports = Object.keys(state);

	return {
		exports: exports.length,
		declared: declarations.split("\\n").filter((line) => line.startsWith("\\texport const ")).length,
		undeclared: exports.filter(
			(name) => !declarations.includes(\`\\texport const \${name}: typeof state.\${name};\`),
		),
		readFile: exports.includes("readFile"),
	};
}`);

	assert.deepEqual(YAML.parse(text), {
		exports: Object.keys(stateProvider().fns).length,
		declared: Object.keys(stateProvider().fns).length,
		undeclared: [],
		readFile: true,
	});
});

test("names the sandbox module in its own declarations", async () => {
	const { text } = await run(`import { searchFiles } from "virtual:sandbox";

const lines = async (query) => {
	const hits = await searchFiles({
		pattern: "/node_modules/virtual:sandbox/index.d.ts",
		query,
		options: { caseSensitive: true },
	});

	return hits.flatMap((hit) => hit.matches.map((match) => match.lineText));
};

export default async function () {
	return {
		banner: await lines("── sandbox object"),
		example: await lines("e.g. readFile"),
		declaration: await lines("const sandbox: {"),
		mentioningState: await lines("state"),
	};
}`);
	assert.deepEqual(YAML.parse(text), {
		banner: [`\t// ── sandbox object ${"─".repeat(56)}`],
		example: ["\t// Every method takes a single object argument, e.g. readFile({ path })."],
		declaration: ["\tconst sandbox: {"],
		mentioningState: [],
	});
});

test("declares the state module under the specifier it is imported by", async () => {
	const { text } = await run(`import { searchFiles } from "virtual:sandbox";

export default async function () {
	const hits = await searchFiles({
		pattern: "/node_modules/virtual:state/index.d.ts",
		query: "^(declare module|\\tconst) ",
		options: { regex: true },
	});

	return hits.flatMap((hit) => hit.matches.map((match) => match.lineText));
}`);
	assert.deepEqual(YAML.parse(text), ['declare module "virtual:state" {', "\tconst state: {"]);
});

test("searches the declarations like any other files", async () => {
	const { text } = await run(`import { searchFiles } from "virtual:sandbox";

export default async function () {
	const hits = await searchFiles({ pattern: "/node_modules/*/index.d.ts", query: "replaceInFiles(args:" });
	return hits.map((hit) => hit.path).sort();
}`);
	assert.deepEqual(YAML.parse(text), [
		"/node_modules/virtual:sandbox/index.d.ts",
		"/node_modules/virtual:state/index.d.ts",
	]);
});

test("writes to /workspace without touching the host disk", async () => {
	const { text } = await run(`import { writeFile, readFile } from "virtual:sandbox";

export default async function () {
	await writeFile({ path: "/workspace/probe.txt", content: "written in memory" });
	return readFile({ path: "/workspace/probe.txt" });
}`);
	assert.equal(text, "written in memory");
	await assert.rejects(access("/workspace/probe.txt"), { code: "ENOENT" });
});

test("keeps /workspace between executions", async () => {
	await run(`import { writeFile } from "virtual:sandbox";

export default async function () {
	return writeFile({ path: "/workspace/carried.txt", content: "still here" });
}`);
	const { text } = await run(`import { readFile } from "virtual:sandbox";

export default async function () {
	return readFile({ path: "/workspace/carried.txt" });
}`);
	assert.equal(text, "still here");
});

test("keeps the host filesystem out of the sandbox filesystem", async () => {
	const { text } = await run(`import { exists } from "virtual:sandbox";

export default async function () {
	return exists({ path: "/etc/passwd" });
}`);
	assert.equal(text, "false");
});

/*
 * The bridge to the host is JSON in both directions, and a Uint8Array does not survive it on its
 * own: it leaves as a plain indexed object and what comes back is one too. Both filesystems take
 * and return bytes, so a round trip is what proves the two sides still agree on the tagging.
 */
test("carries bytes through the sandbox filesystem unchanged", async () => {
	const { text } = await run(`import { writeFileBytes, readFileBytes, stat } from "virtual:sandbox";

export default async function () {
	const written = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 1, 250, 255]);

	await writeFileBytes({ path: "/workspace/bytes.bin", content: written });

	const read = await readFileBytes({ path: "/workspace/bytes.bin" });

	return {
		size: (await stat({ path: "/workspace/bytes.bin" })).size,
		isUint8Array: read instanceof Uint8Array,
		bytes: [...read],
	};
}`);

	assert.deepEqual(YAML.parse(text), {
		size: 12,
		isUint8Array: true,
		bytes: [137, 80, 78, 71, 13, 10, 26, 10, 0, 1, 250, 255],
	});
});

test("carries bytes to the host filesystem unchanged", async () => {
	const file = join(scratch, "bytes.bin");
	const { text } = await run(`import { writeFileBytes, readFileBytes } from "virtual:state";

export default async function () {
	await writeFileBytes({ path: ${JSON.stringify(file)}, content: new Uint8Array([0, 127, 128, 255]) });

	return [...(await readFileBytes({ path: ${JSON.stringify(file)} }))];
}`);

	assert.deepEqual(YAML.parse(text), [0, 127, 128, 255]);
	assert.deepEqual([...(await readFile(file))], [0, 127, 128, 255]);
});

/*
 * The codec walks a value looking for bytes in it, so it has to stop at anything that is not a
 * plain object: the Date stat() carries is JSON's own to serialise, and recursing into one would
 * leave {} behind.
 */
test("leaves a value the codec does not own alone", async () => {
	const { text } = await run(`import { writeFile, stat } from "virtual:sandbox";

export default async function () {
	await writeFile({ path: "/workspace/dated.txt", content: "when" });

	const { mtime } = await stat({ path: "/workspace/dated.txt" });

	return { type: typeof mtime, parses: Number.isFinite(Date.parse(mtime)) };
}`);

	assert.deepEqual(YAML.parse(text), { type: "string", parses: true });
});
