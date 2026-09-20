import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Sandbox, discard, fsProvider } from "codemode-sandbox";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, test } from "node:test";

import { codeServer } from "./server.ts";
import { plain } from "./reading.ts";

const sandbox = new Sandbox({ providers: [fsProvider()] });
const client = new Client({ name: "test", version: "1.0.0" });
const wrapped = await codeServer(sandbox);
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

await wrapped.connect(serverTransport);
await client.connect(clientTransport);

/* Serves whatever a test asks it for, so a Response carries a real content type into the sandbox. */
const served = { type: "text/plain", body: Buffer.from("") };
const origin = createServer((request, response) => {
	response.writeHead(200, { "content-type": served.type });
	response.end(served.body);
});

await new Promise<void>((resolve) => {
	origin.listen(0, "127.0.0.1", () => {
		resolve();
	});
});

const { port } = origin.address() as { port: number };

after(async () => {
	await discard();
	await sandbox.dispose();
	origin.close();
});

function fetching(type: string, body: Buffer | string) {
	served.type = type;
	served.body = Buffer.from(body);

	return `export const answer = await fetch("http://127.0.0.1:${port}/");`;
}

/*
 * What a value is, said by whoever produced it. A Response carries a content type, which beats
 * reading the text and guessing — the guess is what once recoloured a fetched page's heading.
 */
test("tags a fetched image by the content type it came with", async () => {
	const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
	const result = await client.callTool({
		name: "code",
		arguments: { code: fetching("image/png", png) },
	});
	const [label, shot] = result.content as { type: string; text?: string; data?: string; mimeType?: string }[];

	assert.equal(label?.text, "[answer — image]\n");
	assert.equal(shot?.type, "image");
	assert.equal(shot?.mimeType, "image/png");
	assert.equal(shot?.data, png.toString("base64"));
});

test("tags fetched markdown by the content type it came with", async () => {
	const result = await client.callTool({
		name: "code",
		arguments: { code: fetching("text/markdown", "# Heading\n\nprose\n") },
	});

	assert.deepEqual(plain(result.content), [
		{ type: "text", text: "[answer — markdown, 4 lines]\n", _meta: { "codemode/encoding": "label" } },
		{
			type: "text",
			text: "# Heading\n\nprose\n",
			_meta: { "codemode/encoding": "markdown", "codemode/name": "answer" },
		},
	]);
});

/* The same heading, served as what a web page actually is, must not be read as a document. */
test("leaves a fetched page as text, heading and all", async () => {
	const result = await client.callTool({
		name: "code",
		arguments: { code: fetching("text/plain", "# Heading\n\nprose\n") },
	});

	assert.deepEqual(plain(result.content), [
		{ type: "text", text: "[answer — text, 4 lines]\n", _meta: { "codemode/encoding": "label" } },
		{
			type: "text",
			text: "# Heading\n\nprose\n",
			_meta: { "codemode/encoding": "text", "codemode/name": "answer" },
		},
	]);
});

/* Nothing on disk carries a content type, so bytes are known by the bytes they begin with. */
test("tags exported bytes by the signature they open with", async () => {
	const result = await client.callTool({
		name: "code",
		arguments: { code: "export const shot = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);" },
	});
	const [label, shot] = result.content as { type: string; text?: string; data?: string; mimeType?: string }[];

	assert.equal(label?.text, "[shot — image]\n");
	assert.equal(shot?.type, "image");
	assert.equal(shot?.mimeType, "image/png");
	assert.equal(shot?.data, "iVBORw0KGgoAAAAA");
});

test("tags a diff by its hunk headers", async () => {
	const result = await client.callTool({
		name: "code",
		arguments: { code: String.raw`export const patch = "--- a\n+++ b\n@@ -1,2 +1,2 @@\n-one\n+two\n";` },
	});

	assert.deepEqual(plain(result.content), [
		{ type: "text", text: "[patch — diff, 6 lines]\n", _meta: { "codemode/encoding": "label" } },
		{
			type: "text",
			text: "--- a\n+++ b\n@@ -1,2 +1,2 @@\n-one\n+two\n",
			_meta: { "codemode/encoding": "diff", "codemode/name": "patch" },
		},
	]);
});

/* Text that merely reads like something stays what it is: no parser is run over it hoping. */
test("leaves text that only looks like a document alone", async () => {
	const result = await client.callTool({
		name: "code",
		arguments: { code: String.raw`export const notes = "# Heading\n\n- one\nconst a = 1;\n";` },
	});

	assert.deepEqual(plain(result.content), [
		{ type: "text", text: "[notes — text, 5 lines]\n", _meta: { "codemode/encoding": "label" } },
		{
			type: "text",
			text: "# Heading\n\n- one\nconst a = 1;\n",
			_meta: { "codemode/encoding": "text", "codemode/name": "notes" },
		},
	]);
});

test("lets a module's own tag beat what the content would be taken for", async () => {
	const result = await client.callTool({
		name: "code",
		arguments: {
			code: 'import { text } from "virtual:content";\n\nexport const patch = text("@@ -1,2 +1,2 @@\\n-one\\n+two\\n");',
		},
	});

	assert.deepEqual(plain(result.content), [
		{ type: "text", text: "[patch — text, 4 lines]\n", _meta: { "codemode/encoding": "label" } },
		{
			type: "text",
			text: "@@ -1,2 +1,2 @@\n-one\n+two\n",
			_meta: { "codemode/encoding": "text", "codemode/name": "patch" },
		},
	]);
});

/* A tag is final: resolving a Response inside one must fill it in, never replace the kind. */
test("keeps a module's tag around a response it wrapped", async () => {
	served.type = "text/markdown";
	served.body = Buffer.from("# Heading\n\nprose\n");

	const result = await client.callTool({
		name: "code",
		arguments: {
			code:
				'import { text } from "virtual:content";\n\n' +
				`export const answer = text(await fetch("http://127.0.0.1:${port}/"));`,
		},
	});

	assert.deepEqual(plain(result.content), [
		{ type: "text", text: "[answer — text, 4 lines]\n", _meta: { "codemode/encoding": "label" } },
		{
			type: "text",
			text: "# Heading\n\nprose\n",
			_meta: { "codemode/encoding": "text", "codemode/name": "answer" },
		},
	]);
});

