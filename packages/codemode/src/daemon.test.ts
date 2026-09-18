import assert from "node:assert/strict";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import type { Ask } from "./broker.ts";
import type { ExecuteResult } from "./executor.ts";
import { Daemon } from "./daemon.ts";

type Run = (ask: Ask) => Promise<ExecuteResult>;

const directory = await mkdtemp(join(tmpdir(), "codemode-daemon-"));
const running: Daemon[] = [];

after(async () => {
	await Promise.all(running.map((daemon) => daemon.stop()));
});

async function daemonOver(run: Run) {
	const daemon = new Daemon({
		execute: (_code, ask) => run(ask),
		addressFile: join(directory, `${running.length}.json`),
		stepTimeoutMs: 50,
	});

	running.push(daemon);

	const address = await daemon.start();

	async function post(path: string, body: unknown, token = address.token) {
		const answered = await fetch(`http://127.0.0.1:${address.port}${path}`, {
			method: "POST",
			headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
			body: JSON.stringify(body),
		});

		return { status: answered.status, body: (await answered.json()) as Record<string, unknown> };
	}

	return { address, post };
}

type Post = (path: string, body: unknown) => Promise<{ body: Record<string, unknown> }>;

function answersTo(
	step: Record<string, unknown>,
	answer: (op: string, args: unknown[]) => unknown,
) {
	const calls = (step.calls ?? []) as { id: number; op: string; args: unknown[] }[];

	return calls.map((call) => {
		try {
			return { id: call.id, value: answer(call.op, call.args) };
		} catch (error) {
			return { id: call.id, error: (error as Error).message };
		}
	});
}

async function runIdOf(post: Post, from: { code: string } | { runId: unknown }) {
	if ("runId" in from) return from.runId;

	const begun = await post("/run", from);

	return begun.body.runId;
}

/* Drives a run the way the mod does: one request per batch of answers. */
async function drive(
	post: Post,
	from: { code: string } | { runId: unknown },
	answer: (op: string, args: unknown[]) => unknown,
) {
	const runId = await runIdOf(post, from);
	const steps: string[] = [];
	const first = await post("/step", { runId });
	let step = first.body;

	for (;;) {
		steps.push(step.kind as string);

		if (step.kind === "done") return { steps, done: step };

		const next = await post("/step", { runId, answers: answersTo(step, answer) });

		step = next.body;
	}
}

test("a run that asks for nothing is done at its first step", async () => {
	const { post } = await daemonOver(() => Promise.resolve({ result: 42 }));
	const begun = await post("/run", { code: "export default () => 42" });
	const { runId } = begun.body;

	assert.deepEqual(await post("/step", { runId }), {
		status: 200,
		body: { kind: "done", text: "42\n", isError: false },
	});
});

test("a capability call reaches the driver, and its answer reaches the code", async () => {
	const { post } = await daemonOver(async (ask) => {
		const read = await ask("fs.read", "/repo/a.ts");

		return { result: read.length };
	});
	const begun = await post("/run", { code: "" });
	const { runId } = begun.body;
	const step = await post("/step", { runId });

	assert.deepEqual(step.body, {
		kind: "calls",
		calls: [{ id: 1, op: "fs.read", args: ["/repo/a.ts"] }],
	});

	const answered = await post("/step", { runId, answers: [{ id: 1, value: "abcde" }] });

	assert.deepEqual(answered.body, { kind: "done", text: "5\n", isError: false });
});

test("calls the code made together arrive in one step", async () => {
	const { post } = await daemonOver(async (ask) => {
		const [first, second] = await Promise.all([
			ask("fs.read", "/a.ts"),
			ask("fs.read", "/b.ts"),
		]);

		return { result: `${first}${second}` };
	});

	const { done, steps } = await drive(post, { code: "" }, (_op, args) =>
		args[0] === "/a.ts" ? "one " : "two",
	);

	assert.deepEqual(done, { kind: "done", text: "one two", isError: false });
	assert.deepEqual(steps, ["calls", "done"]);
});

test("an answered error is thrown inside the run, where the code can catch it", async () => {
	const { post } = await daemonOver(async (ask) => {
		try {
			await ask("fs.read", "/missing.ts");
			return { result: "read it" };
		} catch (error) {
			return { result: (error as Error).message };
		}
	});

	const { done } = await drive(post, { code: "" }, () => {
		throw new Error("ENOENT: no such file or directory");
	});

	assert.deepEqual(done, {
		kind: "done",
		text: "ENOENT: no such file or directory",
		isError: false,
	});
});

test("a step with nothing to report answers waiting, and the run goes on", async () => {
	const { post } = await daemonOver(async (ask) => {
		await new Promise((resolve) => {
			setTimeout(resolve, 120);
		});

		return { result: await ask("fs.exists", "/a.ts") };
	});

	const { steps, done } = await drive(post, { code: "" }, () => true);

	assert.equal(steps[0], "waiting");
	assert.deepEqual(done, { kind: "done", text: "true\n", isError: false });
});

test("a run that throws is reported as an error, not a crash", async () => {
	const { post } = await daemonOver(() => Promise.reject(new Error("workerd would not start")));
	const begun = await post("/run", { code: "" });
	const { runId } = begun.body;

	assert.deepEqual(await post("/step", { runId }), {
		status: 200,
		body: { kind: "done", text: "Error: workerd would not start", isError: true },
	});
});

test("a second run waits for the first, so one isolate runs at a time", async () => {
	const order: string[] = [];
	const { post } = await daemonOver(async (ask) => {
		const name = await ask("fs.read", "/name");

		order.push(name);

		return { result: name };
	});

	const first = await runIdOf(post, { code: "one" });
	const second = await runIdOf(post, { code: "two" });
	const firstStep = await post("/step", { runId: first });
	const secondStep = await post("/step", { runId: second });

	assert.deepEqual([firstStep.body.kind, secondStep.body.kind, order], ["calls", "waiting", []]);

	await post("/step", { runId: first, answers: [{ id: 1, value: "one" }] });
	await drive(post, { runId: second }, () => "two");

	assert.deepEqual(order, ["one", "two"]);
});

test("a step for a run nobody started is refused by name", async () => {
	const { post } = await daemonOver(() => Promise.resolve({ result: undefined }));

	assert.deepEqual(await post("/step", { runId: "nope" }), {
		status: 404,
		body: { error: "no run nope" },
	});
});

test("a request without the daemon's token is refused", async () => {
	const { post } = await daemonOver(() => Promise.resolve({ result: undefined }));

	assert.deepEqual(await post("/run", { code: "" }, "guessed"), {
		status: 401,
		body: { error: "unauthorized" },
	});
});

test("the address file names the port, the token and the process, and only its owner may read it", async () => {
	const { address } = await daemonOver(() => Promise.resolve({ result: undefined }));
	const text = await readFile(address.file, "utf8");
	const written = JSON.parse(text) as Record<string, unknown>;

	assert.deepEqual(written, { port: address.port, token: address.token, pid: process.pid });
	const stats = await stat(address.file);

	assert.equal(stats.mode & 0o777, 0o600);
});

test("the idle clock is reset by any request, so a daemon knows its session has gone", async () => {
	const { address, post } = await daemonOver(() => Promise.resolve({ result: undefined }));

	await new Promise((resolve) => {
		setTimeout(resolve, 30);
	});

	const idleBefore = running.at(-1)?.idleFor() ?? 0;

	await fetch(`http://127.0.0.1:${address.port}/health`);
	await post("/run", { code: "" });

	assert.ok(idleBefore >= 30, `idle for ${idleBefore} ms`);
	assert.ok((running.at(-1)?.idleFor() ?? 0) < idleBefore, "the request did not reset the clock");
});

test("health answers without a token, so the mod can wait for the daemon to be up", async () => {
	const { address } = await daemonOver(() => Promise.resolve({ result: undefined }));
	const answered = await fetch(`http://127.0.0.1:${address.port}/health`);

	assert.deepEqual(await answered.json(), { pid: process.pid });
});
