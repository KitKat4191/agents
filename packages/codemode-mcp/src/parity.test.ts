import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Sandbox, discard, fsProvider, paths } from "codemode-sandbox";
import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";

import { codeServer } from "./server.ts";

const sandbox = new Sandbox({ timeoutMs: 30_000, providers: [fsProvider()] });
const client = new Client({ name: "test", version: "1.0.0" });
const wrapped = await codeServer(sandbox);
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
await wrapped.connect(serverTransport);
await client.connect(clientTransport);

after(async () => {
	await discard();
	await sandbox.dispose();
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

	return answer(outcome.content).trim();
}

/*
 * The whole of one filesystem: a path means the same thing to every capability that takes one,
 * and to anything the shell starts. Two filesystems made this untrue, and an agent that learned
 * it the hard way stopped trusting the file capabilities at all.
 */
test("a file written through virtual:fs is at that path for the shell", async () => {
	const said = await run(`import { writeFile } from "virtual:fs";
import { sh } from "virtual:codemode";
import { scratch } from "virtual:arguments";

export default async function () {
	const path = \`\${scratch}/from-fs.txt\`;

	await writeFile({ path, content: "written by the filesystem\\n" });

	const { stdout } = await sh({ command: \`cat \${path}\` });

	return stdout;
}`);

	assert.equal(said, "written by the filesystem");
});

test("a file written by the shell is at that path for virtual:fs", async () => {
	const said = await run(`import { readFile } from "virtual:fs";
import { sh } from "virtual:codemode";
import { scratch } from "virtual:arguments";

export default async function () {
	const path = \`\${scratch}/from-sh.txt\`;

	await sh({ command: \`printf 'written by the shell' > \${path}\` });

	return readFile({ path });
}`);

	assert.equal(said, "written by the shell");
});

test("scratch names a real directory the call can be told about", async () => {
	const directory = await stat(paths.scratch);

	assert.equal(directory.isDirectory(), true);
	assert.equal(
		await run('import { scratch } from "virtual:arguments";\n\nexport default async () => scratch;'),
		paths.scratch,
	);
});

test("the declarations are a real file, readable like any other", async () => {
	const onDisk = await readFile(join(paths.declarations, "virtual-fs.d.ts"), "utf8");

	assert.equal(onDisk.includes('declare module "virtual:fs" {'), true);
	assert.equal(onDisk.includes("\texport const readFile: typeof fs.readFile;"), true);

	const said = await run(`import { sh } from "virtual:codemode";

export default async function () {
	const { stdout } = await sh({ command: "head -1 ${join(paths.declarations, 'virtual-fs.d.ts')}" });

	return stdout;
}`);

	assert.equal(said, onDisk.split("\n")[0]);
});
