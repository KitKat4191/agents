import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Sandbox, discard, fsProvider, paths } from "codemode-sandbox";
import assert from "node:assert/strict";
import { after, test } from "node:test";

import { STATE_TYPES as stateTypes } from "@cloudflare/shell";

import { codeServer } from "./server.ts";
import { plain } from "./reading.ts";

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

test("exposes the code tool and nothing beside it", async () => {
	const { tools } = await client.listTools();
	assert.deepEqual(
		tools.map((tool) => tool.name),
		["code"],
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

	assert.equal((given.content as { text: string }[])[1]?.text, process.cwd());
	assert.equal((overridden.content as { text: string }[])[1]?.text, "/elsewhere");
});

test("serves a call's arguments as a module it imports", async () => {
	const result = await client.callTool({
		name: "code",
		arguments: {
			code: 'import { count } from "virtual:arguments";\n\nexport const doubled = count * 2;',
			arguments: { count: 21 },
		},
	});

	assert.deepEqual(plain(result.content), [
		{ type: "text", text: "[doubled — text]\n", _meta: { "codemode/encoding": "label" } },
		{ type: "text", text: "42", _meta: { "codemode/encoding": "text", "codemode/name": "doubled" } },
	]);
});

/* The row's label is drawn from the module by a cheap model, so a call spends nothing naming itself. */
test("offers arguments as optional, and asks for no summary", async () => {
	const { tools } = await client.listTools();
	const schema = tools[0]?.inputSchema as { required?: string[]; properties: Record<string, unknown> };

	assert.deepEqual(schema.required, ["code"]);
	assert.equal(typeof schema.properties.arguments, "object");
	assert.equal(schema.properties.summary, undefined);
});

test("offers showCode as optional, drawn unless a call passes false", async () => {
	const { tools } = await client.listTools();
	const schema = tools[0]?.inputSchema as {
		properties: Record<string, { type: string; description: string }>;
		required?: string[];
	};

	assert.deepEqual(schema.properties.showCode, {
		type: "boolean",
		description:
			"Draw the module in the transcript, line by line, in place of the one escaped line a tool row shows. " +
			"On by default; pass false to keep the one line.",
	});
	assert.deepEqual(schema.required, ["code"]);
});

test("runs a call that asks for the module to be shown", async () => {
	const result = await client.callTool({
		name: "code",
		arguments: { code: "export default async function () { return 2 + 2; }", showCode: true },
	});

	assert.deepEqual(plain(result.content), [
		{ type: "text", text: "4", _meta: { "codemode/encoding": "text" } },
	]);
});

test("bootstraps from the declaration files instead of declaring the capabilities", async () => {
	const { tools } = await client.listTools();
	const text = String(tools[0]?.description ?? "");
	assert.ok(text.includes('import { readFile } from "virtual:fs";'));
	assert.ok(text.includes(paths.declarations));
	assert.equal(text.includes("virtual:sandbox"), false);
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
