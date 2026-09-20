import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Sandbox, discard, fsProvider } from "codemode-sandbox";
import assert from "node:assert/strict";
import { after, test } from "node:test";

import { codeServer } from "./server.ts";
import { plain } from "./reading.ts";

function join(...rows: string[]): string {
	return rows.join("\n");
}

const sandbox = new Sandbox({ providers: [fsProvider()] });
const client = new Client({ name: "test", version: "1.0.0" });
const wrapped = await codeServer(sandbox);
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

await wrapped.connect(serverTransport);
await client.connect(clientTransport);

after(async () => {
	await discard();
	await sandbox.dispose();
});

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

	/* In the order the module exported them, each saying what it is. */
	assert.deepEqual(plain(result.content), [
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
		{ type: "text", text: "\n[patch — diff, 3 lines]\n", _meta: { "codemode/encoding": "label" } },
		{
			type: "text",
			text: "@@ -1 +1 @@\n-const a = 1;\n+const a = 2;",
			_meta: { "codemode/encoding": "diff", "codemode/name": "patch" },
		},
		{ type: "text", text: "\n[untagged — text]\n", _meta: { "codemode/encoding": "label" } },
		{
			type: "text",
			text: "42",
			_meta: { "codemode/encoding": "text", "codemode/name": "untagged" },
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

	assert.deepEqual(plain(result.content), [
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
	/* oxlint-disable-next-line unicorn/no-unreadable-array-destructuring */
	const [, , , remainder] = result.content as { text: string }[];
	const text = remainder?.text ?? "";
	/*
	 * A string export is clipped the way a returned string always was: by the budget's own token
	 * limit rather than a character count, and it says what the limit was and what it measured.
	 */
	assert.equal(text.length < 25_000, true);
	assert.match(text, /Response was ~12,500 tokens \(limit: 6,000\)/u);
});

/* The protocol refuses a non-base64 image part and drops the whole result with it. */
test("turns data the protocol would refuse into text rather than a refused part", async () => {
	const result = await client.callTool({
		name: "code",
		arguments: {
			code: 'import { image } from "virtual:content";\n\nexport const shot = image("not base64 at all!");',
		},
	});

	assert.deepEqual(plain(result.content), [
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

	assert.deepEqual(plain(result.content), [
		{ type: "text", text: "[answer — text]\n", _meta: { "codemode/encoding": "label" } },
		{ type: "text", text: "42", _meta: { "codemode/encoding": "text", "codemode/name": "answer" } },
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

	assert.deepEqual(plain(structured.content), [
		{ type: "text", text: "a: 1\n", _meta: { "codemode/encoding": "yaml" } },
	]);
	assert.deepEqual(plain(string.content), [
		{ type: "text", text: "Title: a page", _meta: { "codemode/encoding": "text" } },
	]);
});

test("returns what a module logged beside what it answered", async () => {
	const result = await client.callTool({
		name: "code",
		arguments: { code: 'console.log("halfway");\nconsole.warn("careful");\n\nexport const answer = 42;' },
	});

	assert.deepEqual(plain(result.content), [
		{ type: "text", text: "[answer — text]\n", _meta: { "codemode/encoding": "label" } },
		{ type: "text", text: "42", _meta: { "codemode/encoding": "text", "codemode/name": "answer" } },
		{ type: "text", text: "\n[console, 2 lines]\n", _meta: { "codemode/encoding": "label" } },
		{
			type: "text",
			text: "halfway\n[warn] careful",
			_meta: { "codemode/encoding": "text" },
		},
	]);
});

/*
 * Every export is handled on its own: what it is decides how it is encoded, and its name goes on
 * it. Bundling them into one YAML object lost both — a string export came back folded, and a
 * reader could not tell which value was which.
 */
test("gives every export its own part, named and saying what it is", async () => {
	const result = await client.callTool({
		name: "code",
		arguments: {
			code: [
				"export const answer = 42;",
				String.raw`export const notes = "line one\nline two\n";`,
				"export const shape = { a: 1 };",
			].join("\n"),
		},
	});

	assert.deepEqual(plain(result.content), [
		{ type: "text", text: "[answer — text]\n", _meta: { "codemode/encoding": "label" } },
		{ type: "text", text: "42", _meta: { "codemode/encoding": "text", "codemode/name": "answer" } },
		{ type: "text", text: "\n[notes — text, 3 lines]\n", _meta: { "codemode/encoding": "label" } },
		{
			type: "text",
			text: "line one\nline two\n",
			_meta: { "codemode/encoding": "text", "codemode/name": "notes" },
		},
		{ type: "text", text: "\n[shape — yaml, 2 lines]\n", _meta: { "codemode/encoding": "label" } },
		{ type: "text", text: "a: 1\n", _meta: { "codemode/encoding": "yaml", "codemode/name": "shape" } },
	]);
});

/*
 * A module that mutated the host says what it touched with `console.log`. The error path threw
 * every line of that away, at the one moment it decides whether running the module again is safe.
 */
test("returns what a module logged before it threw", async () => {
	const result = await client.callTool({
		name: "code",
		arguments: {
			code: join(
				'console.log("rewrote one.ts");',
				'console.log("rewrote two.ts");',
				'throw new Error("the third would not parse");',
			),
		},
	});

	assert.equal(result.isError, true);
	assert.deepEqual(plain(result.content), [
		{
			type: "text",
			text: "Error: the third would not parse",
			_meta: { "codemode/encoding": "text" },
		},
		{ type: "text", text: "\n[console, 2 lines]\n", _meta: { "codemode/encoding": "label" } },
		{
			type: "text",
			text: "rewrote one.ts\nrewrote two.ts",
			_meta: { "codemode/encoding": "text" },
		},
	]);
});

/* A string export is the case bundling served worst: YAML folded it, and now nothing does. */
test("returns a multi-line string export exactly as the module wrote it", async () => {
	const written = "# notes\n\nfirst line\nsecond line that runs on a good deal further than eighty characters\n";
	const result = await client.callTool({
		name: "code",
		arguments: { code: `export const page = ${JSON.stringify(written)};` },
	});
	const [, page] = plain(result.content) as { text: string }[];

	assert.equal(page?.text, written);
});

/*
 * A value that is genuinely structured leaves as YAML, and YAML's default line width folds it:
 * a multi-line string comes back reflowed with a blank line between every source line, and a
 * long one wrapped mid-token. Both are settled by how it is written, not by what is written.
 */
test("writes a structured result's strings as they stand, folding neither", async () => {
	const notes =
		"first line\nsecond line that runs on a good deal further than eighty characters and then some more\n";
	const path =
		"/tmp/claude-1000/-home-aries-agents/0a84e740-f529-4c20-8570-155e22dd07b1/scratchpad/notes.txt";
	const result = await client.callTool({
		name: "code",
		arguments: {
			code: `export const shape = { notes: ${JSON.stringify(notes)}, path: ${JSON.stringify(path)} };`,
		},
	});

	assert.deepEqual(plain(result.content), [
		{ type: "text", text: "[shape — yaml, 5 lines]\n", _meta: { "codemode/encoding": "label" } },
		{
			type: "text",
			text:
				"notes: |\n" +
				"  first line\n" +
				"  second line that runs on a good deal further than eighty characters and then some more\n" +
				`path: ${path}\n`,
			_meta: { "codemode/encoding": "yaml", "codemode/name": "shape" },
		},
	]);
});

/* A default export answered with one value; there is no name to put on it. */
test("leaves a default export's value as one part, unnamed", async () => {
	const result = await client.callTool({
		name: "code",
		arguments: { code: "export default async function () { return { a: 1 }; }" },
	});

	assert.deepEqual(plain(result.content), [
		{ type: "text", text: "a: 1\n", _meta: { "codemode/encoding": "yaml" } },
	]);
});

/*
 * Parts are drawn apart and read together: a value that does not end in a newline welds itself
 * to the label after it, and every export but the last is such a value.
 */
test("starts each label on a line of its own, so parts do not run together", async () => {
	const result = await client.callTool({
		name: "code",
		arguments: { code: "export const a = 1;\nexport const b = 2;" },
	});
	const texts = (plain(result.content) as { text: string }[]).map((part) => part.text);

	assert.deepEqual(texts, ["[a — text]\n", "1", "\n[b — text]\n", "2"]);
	assert.equal(texts.join(""), "[a — text]\n1\n[b — text]\n2");
});
