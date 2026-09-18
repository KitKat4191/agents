import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";

import { Daemon } from "./daemon.ts";
import { Sandbox } from "./executor.ts";
import { brokeredProviders, publish, sandboxProvider, shellModule } from "./filesystems.ts";

const timeoutMs = 30_000;
const directory = await mkdtemp(join(tmpdir(), "codemode-brokered-"));

const sandbox = new Sandbox({ timeoutMs, providers: [sandboxProvider()] });
const daemon = new Daemon({
	execute: (code, ask) => sandbox.execute(code, brokeredProviders(ask, timeoutMs)),
	addressFile: join(directory, "address.json"),
});

await publish(shellModule);

const address = await daemon.start();

after(async () => {
	await daemon.stop();
	await sandbox.dispose();
});

/*
 * What the mod does on `$`, done here with node's own: the six calls, and nothing else the
 * sandbox could reach.
 */
function kindOf(entry: { isDirectory: () => boolean; isFile: () => boolean }): string {
	if (entry.isDirectory()) return "dir";

	return entry.isFile() ? "file" : "other";
}

async function listFromDisk(path: string): Promise<unknown[]> {
	const entries = await readdir(path, { withFileTypes: true });

	return Promise.all(
		entries.map(async (entry) => ({
			name: entry.name,
			kind: kindOf(entry),
			size: await stat(join(path, entry.name)).then((each) => each.size, () => 0),
		})),
	);
}

function runFromDisk(argv: string[], init: { stdin?: string; cwd?: string } | undefined) {
	return new Promise((resolve) => {
		const child = spawn(argv[0] ?? "", argv.slice(1), { cwd: init?.cwd });
		let stdout = "";
		let stderr = "";

		child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
		child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
		child.on("close", (exitCode) => resolve({ exitCode: exitCode ?? 0, stdout, stderr }));
		/* A command that reads no input can be gone before the write lands. */
		child.stdin.on("error", () => {});

		if (init?.stdin === undefined) child.stdin.end();
		else child.stdin.end(init.stdin);
	});
}

async function statFromDisk(path: string): Promise<unknown> {
	const stats = await stat(path);

	return { kind: kindOf(stats), size: stats.size, mtimeMs: stats.mtimeMs };
}

async function writeToDisk(path: string, text: string): Promise<void> {
	await mkdir(dirname(path), { recursive: true });
	await writeFile(path, text, "utf8");
}

function answerFromDisk(op: string, args: unknown[]): Promise<unknown> {
	const [first, second] = args as [string, string];

	if (op === "fs.read") return readFile(first, "utf8");
	if (op === "fs.exists") return stat(first).then(() => true, () => false);
	if (op === "fs.list") return listFromDisk(first);
	if (op === "fs.stat") return statFromDisk(first);
	if (op === "fs.write") return writeToDisk(first, second);
	if (op === "process.run") {
		return runFromDisk(...(args as [string[], { stdin?: string; cwd?: string } | undefined]));
	}

	throw new Error(`the mod has no answer for ${op}`);
}

async function run(code: string, answer = answerFromDisk) {
	const crossed: string[] = [];
	async function post(path: string, payload: unknown) {
		const answered = await fetch(`http://127.0.0.1:${address.port}${path}`, {
			method: "POST",
			headers: { authorization: `Bearer ${address.token}`, "content-type": "application/json" },
			body: JSON.stringify(payload),
		});

		return (await answered.json()) as Record<string, unknown>;
	}

	const { runId } = await post("/run", { code });
	let step = await post("/step", { runId });

	while (step.kind !== "done") {
		const calls = (step.calls ?? []) as { id: number; op: string; args: unknown[] }[];

		step = await post("/step", {
			runId,
			answers: await Promise.all(
				calls.map(async (call) => {
					crossed.push(call.op);

					try {
						return { id: call.id, value: await answer(call.op, call.args) };
					} catch (error) {
						return { id: call.id, error: (error as Error).message };
					}
				}),
			),
		});
	}

	return { text: step.text as string, isError: step.isError as boolean, crossed };
}

test("the code reads a file it never had access to, through the mod's answer", async () => {
	await writeFile(join(directory, "a.ts"), "export default 42\n", "utf8");

	const { text, crossed } = await run(`import { readFile } from "state";

export default async function () {
	return readFile({ path: ${JSON.stringify(join(directory, "a.ts"))} });
}`);

	assert.equal(text, "export default 42\n");
	assert.deepEqual(crossed, ["fs.read"]);
});

test("a write the code makes lands on the host disk", async () => {
	const path = join(directory, "written", "b.txt");
	const { crossed } = await run(`import { writeFile } from "state";

export default async function () {
	return writeFile({ path: ${JSON.stringify(path)}, content: "from the isolate" });
}`);

	assert.equal(await readFile(path, "utf8"), "from the isolate");
	assert.deepEqual(crossed, ["fs.write"]);
});

test("a stdlib call the engine has no member for decomposes into calls it does", async () => {
	await mkdir(join(directory, "tree"), { recursive: true });
	await writeFile(join(directory, "tree", "one.ts"), "const needle = 1\n", "utf8");
	await writeFile(join(directory, "tree", "two.ts"), "const other = 2\n", "utf8");

	const { text, crossed } = await run(`import { searchFiles } from "state";

export default async function () {
	const found = await searchFiles({ pattern: ${JSON.stringify(join(directory, "tree", "*.ts"))}, query: "needle" });
	return found.map((each) => each.path.split("/").pop());
}`);

	assert.equal(text, "- one.ts\n");
	assert.deepEqual(
		[...new Set(crossed)].toSorted(),
		["fs.list", "fs.read", "fs.stat", "process.run"],
	);
});

test("a delete crosses as the command that performs it, since $.fs has no member for it", async () => {
	const path = join(directory, "doomed.txt");

	await writeFile(path, "here for now", "utf8");

	const { crossed } = await run(`import { rm } from "state";

export default async function () {
	return rm({ path: ${JSON.stringify(path)} });
}`);

	assert.deepEqual(crossed, ["process.run"]);
	assert.equal(await stat(path).then(() => "still there", () => "gone"), "gone");
});

test("sh runs on the host as one process.run, and nothing else", async () => {
	const { text, crossed } = await run(`import { sh } from "codemode";

export default async function () {
	return sh({ command: "printf ran-on-the-host" });
}`);

	assert.equal(text, 'exitCode: 0\nstdout: ran-on-the-host\nstderr: ""\n');
	assert.deepEqual(crossed, ["process.run"]);
});

test("a run nobody answers reaches no disk of its own", async () => {
	const { text, isError } = await run(
		`import { readFile } from "state";

export default async function () {
	try {
		return await readFile({ path: ${JSON.stringify(join(directory, "a.ts"))} });
	} catch (failure) {
		return "refused: " + failure.message;
	}
}`,
		() => {
			throw new Error("the mod refused this call");
		},
	);

	assert.equal(isError, false);
	assert.equal(text, "refused: the mod refused this call");
});
