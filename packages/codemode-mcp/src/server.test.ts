import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Sandbox, stateProvider } from "codemode-sandbox";
import assert from "node:assert/strict";
import { after, test } from "node:test";

import { STATE_TYPES as stateTypes } from "@cloudflare/shell";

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

test("asks for an ES module in the code argument", async () => {
	const { tools } = await client.listTools();
	const properties = tools[0]?.inputSchema.properties as Record<string, { description: string }>;
	assert.equal(
		properties.code?.description,
		"An ES module. It answers with what it exports, or with what its default export returns.",
	);
});

test("gives every call a cwd it did not ask for, and lets it be overridden", async () => {
	const given = await client.callTool({
		name: "code",
		arguments: { code: 'import { cwd } from "virtual:arguments";\n\nexport const seen = cwd;' },
	});
	const overridden = await client.callTool({
		name: "code",
		arguments: {
			code: 'import { cwd } from "virtual:arguments";\n\nexport const seen = cwd;',
			arguments: { cwd: "/elsewhere" },
		},
	});

	assert.equal((given.content as { text: string }[])[0]?.text, `seen: ${process.cwd()}\n`);
	assert.equal((overridden.content as { text: string }[])[0]?.text, "seen: /elsewhere\n");
});

test("serves a call's arguments as a module it imports", async () => {
	const result = await client.callTool({
		name: "code",
		arguments: {
			code: 'import { count } from "virtual:arguments";\n\nexport const doubled = count * 2;',
			arguments: { count: 21 },
		},
	});

	assert.deepEqual(result.content, [
		{ type: "text", text: "doubled: 42\n", _meta: { "codemode/encoding": "yaml" } },
	]);
});

test("offers summary and arguments as optional", async () => {
	const { tools } = await client.listTools();
	const schema = tools[0]?.inputSchema as { required?: string[]; properties: Record<string, unknown> };

	assert.deepEqual(schema.required, ["code"]);
	assert.equal(typeof schema.properties.summary, "object");
	assert.equal(typeof schema.properties.arguments, "object");
});

test("offers showCode as an optional opt-in, so a call that omits it still runs", async () => {
	const { tools } = await client.listTools();
	const schema = tools[0]?.inputSchema as {
		properties: Record<string, { type: string; description: string }>;
		required?: string[];
	};

	assert.deepEqual(schema.properties.showCode, {
		type: "boolean",
		description:
			"Draw the module in the transcript, line by line, in place of the one escaped line a tool row shows.",
	});
	assert.deepEqual(schema.required, ["code"]);
});

test("runs a call that asks for the module to be shown", async () => {
	const result = await client.callTool({
		name: "code",
		arguments: { code: "export default async function () { return 2 + 2; }", showCode: true },
	});

	assert.deepEqual(result.content, [
		{ type: "text", text: "4", _meta: { "codemode/encoding": "text" } },
	]);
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

test("bootstraps from the sandbox filesystem instead of declaring the capabilities", async () => {
	const { tools } = await client.listTools();
	const text = String(tools[0]?.description ?? "");
	assert.ok(text.includes('import { readdir } from "virtual:sandbox";'));
	assert.ok(text.includes("/node_modules"));
	assert.ok(text.includes("/workspace"));
	assert.equal(text.includes("declare const state"), false);
	assert.equal(text.includes("declare const codemode"), false);
});

test("quotes its bootstrap signatures exactly as the declarations do", async () => {
	const { tools } = await client.listTools();
	const text = String(tools[0]?.description ?? "");
	const declared = new Map(
		stateTypes
			.split("\n")
			.map((line) => line.trim())
			.map((line) => [line.slice(0, line.indexOf("(")), line] as const),
	);

	for (const name of ["readFile", "writeFile", "readdir", "glob", "searchFiles"]) {
		assert.equal(text.includes(declared.get(name) ?? name), true, name);
	}
});

/*
 * Every request pays for this text, so it is capped rather than left to grow. Raised from 2000
 * once it carried idioms as well as a bootstrap: the ones that measurably changed how calls get
 * written are worth their tokens, and anything longer belongs in the declarations instead.
 */
test("keeps the description down to a bootstrap", async () => {
	const { tools } = await client.listTools();
	assert.equal(String(tools[0]?.description ?? "").length < 2400, true);
});
