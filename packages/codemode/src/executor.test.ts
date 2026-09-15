import { codeMcpServer } from "@cloudflare/codemode/mcp";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import assert from "node:assert/strict";
import { after, test } from "node:test";

import { capabilityServer } from "./capabilities.ts";
import { description } from "./describe.ts";
import { Sandbox } from "./executor.ts";

const here = import.meta.dirname;
const sandbox = new Sandbox({ timeoutMs: 30_000 });

const client = new Client({ name: "test", version: "1.0.0" });
const wrapped = await codeMcpServer({ server: capabilityServer(), executor: sandbox, description });
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
await wrapped.connect(serverTransport);
await client.connect(clientTransport);

after(async () => {
	await sandbox.dispose();
});

async function run(code: string) {
	const outcome = await client.callTool({ name: "code", arguments: { code } });
	const content = outcome.content as { text: string }[];
	return { text: content[0]?.text ?? "", isError: outcome.isError === true };
}

test("exposes exactly one tool, named code", async () => {
	const { tools } = await client.listTools();
	assert.deepEqual(
		tools.map((tool) => tool.name),
		["code"],
	);
});

test("generates typed declarations for every capability", async () => {
	const { tools } = await client.listTools();
	const text = tools[0]?.description ?? "";
	for (const name of ["readFile", "writeFile", "glob", "sh"]) {
		assert.ok(String(text).includes(name));
	}
	assert.ok(String(text).includes("declare const codemode"));
});

test("returns the value the code returns", async () => {
	const { text, isError } = await run("async () => 6 * 7");
	assert.equal(isError, false);
	assert.ok(String(text).includes("42"));
});

test("accepts a bare final expression", async () => {
	const { text } = await run("const a = 2;\na * 3");
	assert.ok(String(text).includes("6"));
});

test("reads a real file through a host capability", async () => {
	const { text } = await run(
		`async () => { const body = await codemode.readFile({ path: "${here}/describe.ts" }); return body.split("\\n")[0]; }`,
	);
	assert.ok(String(text).includes("export const description"));
});

test("runs a shell command through a host capability", async () => {
	const { text } = await run(
		'async () => { const out = await codemode.sh({ command: "echo hi" }); return out.stdout.trim(); }',
	);
	assert.ok(String(text).includes("hi"));
});

test("aggregates many capability calls into one small result", async () => {
	const { text } = await run(
		`async () => {
			const names = await codemode.glob({ pattern: "*.ts", directory: "${here}" });
			const bodies = await Promise.all(names.map((name) => codemode.readFile({ path: "${here}/" + name })));
			return { files: names.length, lines: bodies.reduce((total, body) => total + body.split("\\n").length, 0) > 0 };
		}`,
	);
	assert.ok(String(text).includes("files"));
	assert.ok(String(text).includes("true"));
});

test("denies direct network access from inside the sandbox", async () => {
	const { text } = await run(
		'async () => { try { await fetch("https://example.com"); return "reached the internet"; } catch (error) { return error.message; } }',
	);
	assert.ok(!String(text).includes("reached the internet"));
	assert.ok(String(text).includes("not permitted"));
});

test("denies direct filesystem access from inside the sandbox", async () => {
	const { text } = await run(
		'async () => { try { await import("node:fs"); return "imported"; } catch (error) { return error.message; } }',
	);
	assert.ok(String(text).includes("No such module"));
});

test("host capabilities stay subject to operating system permissions", async () => {
	const { text } = await run(
		'async () => { try { await codemode.readFile({ path: "/etc/shadow" }); return "read it"; } catch (error) { return error.message; } }',
	);
	assert.ok(String(text).includes("EACCES"));
});

test("reports a thrown error as a tool error", async () => {
	const { text, isError } = await run('async () => { throw new Error("boom"); }');
	assert.equal(isError, true);
	assert.ok(String(text).includes("boom"));
});
