import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Sandbox, discard, fsProvider, paths } from "codemode-sandbox";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import YAML from "yaml";

import { codeServer } from "./server.ts";

const sandbox = new Sandbox({ timeoutMs: 30_000, providers: [fsProvider()] });

const client = new Client({ name: "test", version: "1.0.0" });
const wrapped = await codeServer(sandbox);
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
await wrapped.connect(serverTransport);
await client.connect(clientTransport);

const scratch = await mkdtemp(join(tmpdir(), "codemode-bytes-"));

after(async () => {
	await discard();
	await sandbox.dispose();
	await rm(scratch, { recursive: true, force: true });
});

/* The first part that is not a label: what the call answered, not the name on it. */
function answer(content: unknown): string {
	const parts = (Array.isArray(content) ? content : []) as {
		text?: string;
		_meta?: Record<string, unknown>;
	}[];

	return parts.find((part) => part._meta?.["codemode/encoding"] !== "label")?.text ?? "";
}

async function run(code: string) {
	const outcome = await client.callTool({ name: "code", arguments: { code } });

	return { text: answer(outcome.content), isError: outcome.isError === true };
}

const declarations = JSON.stringify(paths.declarations);

test("lists a declaration file for every importable module", async () => {
	const { text } = await run(`import { readdir } from "virtual:fs";

export default async function () {
	return (await readdir({ path: ${declarations} })).sort();
}`);

	assert.deepEqual(YAML.parse(text), [
		"virtual-arguments.d.ts",
		"virtual-codemode.d.ts",
		"virtual-content.d.ts",
		"virtual-fs.d.ts",
	]);
});

/* The declarations are the module's own: every name it exports is declared, and nothing else. */
test("declares every export of a module in its declaration file", async () => {
	const { text } = await run(`import * as fs from "virtual:fs";
import { readFile } from "virtual:fs";

export default async function () {
	const declared = await readFile({ path: ${declarations} + "/virtual-fs.d.ts" });
	const exports = Object.keys(fs);

	return {
		exports: exports.length,
		declared: declared.split("\\n").filter((line) => line.startsWith("\\texport const ")).length,
		undeclared: exports.filter(
			(name) => !declared.includes(\`\\texport const \${name}: typeof fs.\${name};\`),
		),
		readFile: exports.includes("readFile"),
	};
}`);

	assert.deepEqual(YAML.parse(text), {
		exports: Object.keys(fsProvider().fns).length,
		declared: Object.keys(fsProvider().fns).length,
		undeclared: [],
		readFile: true,
	});
});

test("declares the filesystem under the specifier it is imported by", async () => {
	const { text } = await run(`import { searchFiles } from "virtual:fs";

export default async function () {
	const hits = await searchFiles({
		pattern: ${declarations} + "/virtual-fs.d.ts",
		query: "^(declare module|\\tconst) ",
		options: { regex: true },
	});

	return hits.flatMap((hit) => hit.matches.map((match) => match.lineText));
}`);

	assert.deepEqual(YAML.parse(text), ['declare module "virtual:fs" {', "\tconst fs: {"]);
});

test("searches the declarations like any other files", async () => {
	const { text } = await run(`import { searchFiles } from "virtual:fs";

export default async function () {
	const hits = await searchFiles({ pattern: ${declarations} + "/*.d.ts", query: "replaceInFiles(args:" });

	return hits.map((hit) => hit.path.split("/").pop()).sort();
}`);

	assert.deepEqual(YAML.parse(text), ["virtual-fs.d.ts"]);
});

test("keeps scratch between executions", async () => {
	await run(`import { writeFile } from "virtual:fs";
import { scratch } from "virtual:arguments";

export default async function () {
	return writeFile({ path: scratch + "/carried.txt", content: "still here" });
}`);

	const { text } = await run(`import { readFile } from "virtual:fs";
import { scratch } from "virtual:arguments";

export default async function () {
	return readFile({ path: scratch + "/carried.txt" });
}`);

	assert.equal(text, "still here");
});

/*
 * The bridge to the host is JSON in both directions, and a Uint8Array does not survive it on its
 * own: it leaves as a plain indexed object and what comes back is one too. A round trip against a
 * real file is what proves the two sides still agree on the tagging.
 */
test("carries bytes to the filesystem unchanged", async () => {
	const file = join(scratch, "bytes.bin");
	const { text } = await run(`import { writeFileBytes, readFileBytes, stat } from "virtual:fs";

export default async function () {
	await writeFileBytes({ path: ${JSON.stringify(file)}, content: new Uint8Array([137, 80, 78, 71, 0, 1, 250, 255]) });

	const read = await readFileBytes({ path: ${JSON.stringify(file)} });

	return {
		size: (await stat({ path: ${JSON.stringify(file)} })).size,
		isUint8Array: read instanceof Uint8Array,
		bytes: [...read],
	};
}`);

	assert.deepEqual(YAML.parse(text), {
		size: 8,
		isUint8Array: true,
		bytes: [137, 80, 78, 71, 0, 1, 250, 255],
	});
	assert.deepEqual([...(await readFile(file))], [137, 80, 78, 71, 0, 1, 250, 255]);
});

/*
 * The codec walks a value looking for bytes in it, so it has to stop at anything that is not a
 * plain object: the Date stat() carries is JSON's own to serialise, and recursing into one would
 * leave {} behind.
 */
test("leaves a value the codec does not own alone", async () => {
	const { text } = await run(`import { writeFile, stat } from "virtual:fs";
import { scratch } from "virtual:arguments";

export default async function () {
	const path = scratch + "/dated.txt";

	await writeFile({ path, content: "when" });

	const { mtime } = await stat({ path });

	return { type: typeof mtime, parses: Number.isFinite(Date.parse(mtime)) };
}`);

	assert.deepEqual(YAML.parse(text), { type: "string", parses: true });
});
