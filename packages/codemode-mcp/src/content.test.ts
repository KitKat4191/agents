import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Sandbox, stateProvider } from "codemode-sandbox";
import assert from "node:assert/strict";
import { after, test } from "node:test";

import { codeServer } from "./server.ts";

const sandbox = new Sandbox({ providers: [stateProvider()] });
const client = new Client({ name: "test", version: "1.0.0" });
const wrapped = await codeServer(sandbox);
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

await wrapped.connect(serverTransport);
await client.connect(clientTransport);

after(async () => {
	await sandbox.dispose();
});

/*
 * A module says what it is returning rather than leaving a renderer to sniff it: each tagged
 * export leaves as its own content part, naming its kind and the export it came from.
 */
test("gives each tagged export its own part, naming the kind", async () => {
	const result = await client.callTool({
		name: "code",
		arguments: {
			code: [
				'import { code, diff } from "virtual:content";',
				"",
				'export const before = code("const a = 1;", { language: "typescript" });',
				String.raw`export const patch = diff("@@ -1 +1 @@\n-const a = 1;\n+const a = 2;");`,
				"export const untagged = 42;",
			].join("\n"),
		},
	});

	assert.deepEqual(result.content, [
		{ type: "text", text: "[exports — yaml, 2 lines]\n", _meta: { "codemode/encoding": "label" } },
		{ type: "text", text: "untagged: 42\n", _meta: { "codemode/encoding": "yaml" } },
		{
			type: "text",
			text: "[before — code, typescript]\n",
			_meta: { "codemode/encoding": "label" },
		},
		{
			type: "text",
			text: "const a = 1;",
			_meta: {
				"codemode/encoding": "code",
				"codemode/name": "before",
				"codemode/language": "typescript",
			},
		},
		{ type: "text", text: "[patch — diff, 3 lines]\n", _meta: { "codemode/encoding": "label" } },
		{
			type: "text",
			text: "@@ -1 +1 @@\n-const a = 1;\n+const a = 2;",
			_meta: { "codemode/encoding": "diff", "codemode/name": "patch" },
		},
	]);
});

test("returns a tagged image as an image part", async () => {
	const result = await client.callTool({
		name: "code",
		arguments: {
			code: [
				'import { image } from "virtual:content";',
				"",
				'export const shot = image("aGVsbG8=", { mimeType: "image/png", alt: "a greeting" });',
			].join("\n"),
		},
	});

	assert.deepEqual(result.content, [
		{ type: "text", text: "[shot — image]\n", _meta: { "codemode/encoding": "label" } },
		{
			type: "image",
			data: "aGVsbG8=",
			mimeType: "image/png",
			_meta: {
				"codemode/encoding": "image",
				"codemode/name": "shot",
				"codemode/alt": "a greeting",
			},
		},
	]);
});

/*
 * The budget keeps a result from flooding the context the model reads; an image is not that, so
 * its data is taken from the result the sandbox returned, not the copy the budget has shrunk.
 */
test("returns an image larger than the response budget whole", async () => {
	const result = await client.callTool({
		name: "code",
		arguments: {
			code: 'import { image } from "virtual:content";\n\nexport const shot = image(new Uint8Array(60000).fill(7));',
		},
	});
	const [label, shot] = result.content as { type: string; text?: string; data?: string }[];

	assert.equal(label?.text, "[shot — image]\n");
	assert.equal(shot?.type, "image");
	assert.equal(shot?.data?.length, 80_000);
});

/* The budget still holds for everything the model does read, beside an image that escapes it. */
test("still holds an untagged export to the response budget", async () => {
	const result = await client.callTool({
		name: "code",
		arguments: {
			code:
				'import { image } from "virtual:content";\n\n' +
				'export const shot = image("aGVsbG8=");\n' +
				'export const filler = "x".repeat(50000);',
		},
	});
	const [, remainder] = result.content as { text: string }[];

	assert.equal((remainder?.text.length ?? 0) <= 24_000, true);
	assert.match(remainder?.text ?? "", /--- TRUNCATED --- 50,000 chars/u);
});

/* The protocol refuses a non-base64 image part and drops the whole result with it. */
test("turns data the protocol would refuse into text rather than a refused part", async () => {
	const result = await client.callTool({
		name: "code",
		arguments: {
			code: 'import { image } from "virtual:content";\n\nexport const shot = image("not base64 at all!");',
		},
	});

	assert.deepEqual(result.content, [
		{ type: "text", text: "[shot — text]\n", _meta: { "codemode/encoding": "label" } },
		{
			type: "text",
			text: 'the image data is not base64, which the protocol refuses: "not base64 at all!"',
			_meta: { "codemode/encoding": "text", "codemode/name": "shot" },
		},
	]);
});

test("leaves an untagged result exactly as it was", async () => {
	const result = await client.callTool({
		name: "code",
		arguments: { code: "export const answer = 6 * 7;" },
	});

	assert.deepEqual(result.content, [
		{ type: "text", text: "answer: 42\n", _meta: { "codemode/encoding": "yaml" } },
	]);
});

test("says which encoding a result carries, so a renderer need not guess", async () => {
	const structured = await client.callTool({
		name: "code",
		arguments: { code: "export default async function () { return { a: 1 }; }" },
	});
	const string = await client.callTool({
		name: "code",
		arguments: { code: 'export default async function () { return "Title: a page"; }' },
	});

	assert.deepEqual(structured.content, [
		{ type: "text", text: "a: 1\n", _meta: { "codemode/encoding": "yaml" } },
	]);
	assert.deepEqual(string.content, [
		{ type: "text", text: "Title: a page", _meta: { "codemode/encoding": "text" } },
	]);
});

test("returns what a module logged beside what it answered", async () => {
	const result = await client.callTool({
		name: "code",
		arguments: { code: 'console.log("halfway");\nconsole.warn("careful");\n\nexport const answer = 42;' },
	});

	assert.deepEqual(result.content, [
		{ type: "text", text: "answer: 42\n", _meta: { "codemode/encoding": "yaml" } },
		{ type: "text", text: "[console, 2 lines]\n", _meta: { "codemode/encoding": "label" } },
		{
			type: "text",
			text: "halfway\n[warn] careful",
			_meta: { "codemode/encoding": "text" },
		},
	]);
});
