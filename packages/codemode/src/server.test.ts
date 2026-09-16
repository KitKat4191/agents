import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import assert from "node:assert/strict";
import { after, test } from "node:test";

import { STATE_TYPES as stateTypes } from "@cloudflare/shell";

import { Sandbox } from "./executor.ts";
import { codeServer } from "./server.ts";
import { stateProvider } from "./filesystems.ts";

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
		"An ES module whose default export is the function to run",
	);
});

test("bootstraps from the sandbox filesystem instead of declaring the capabilities", async () => {
	const { tools } = await client.listTools();
	const text = String(tools[0]?.description ?? "");
	assert.ok(text.includes('import { readdir, readFile } from "sandbox";'));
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

test("keeps the description down to a bootstrap", async () => {
	const { tools } = await client.listTools();
	assert.equal(String(tools[0]?.description ?? "").length < 2000, true);
});
