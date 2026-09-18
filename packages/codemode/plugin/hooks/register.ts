import type { EngineInterface, On } from "claude-code";

import { description } from "./description.ts";
import { type Answer, type Call, addressPath, runToCompletion } from "./protocol.ts";

interface Address {
	port: number;
	token: string;
	pid: number;
}

const name = "code";
const startupTries = 60;
const startupWaitMs = 100;

const inputSchema = {
	type: "object",
	properties: {
		code: {
			type: "string",
			description: "An ES module whose default export is the function to run",
		},
	},
	required: ["code"],
};

/*
 * The codemode mod: the tool is registered on `$`, and the sandbox reaches the host only
 * through the six calls this module answers — so what the agent's code did is the calls it
 * made, each one an event the engine can see, refuse and record.
 *
 * Every one of those calls is written out in this file rather than in a module of its own,
 * because `$` is followed only into a function declared beside it: what this plugin can do
 * to the machine is what you can read here, and `claude plugin validate` lists it.
 *
 * @param on the engine's registrar
 */
export function register(on: On) {
	on("session.start", async ($, e, next) => {
		const answered = await next(e);

		await $.tool.register({ name, description, inputSchema });

		return answered;
	});

	on("tool.call", async ($, e, next) => {
		if (e.tool !== `mcp__${$.plugin.name}__${name}`) return next(e);

		const address = await daemonOf($);
		const code = String((e as { code?: unknown }).code ?? "");
		const { text, isError } = await runToCompletion({
			post: (path, payload) => post($, address, { path, payload }),
			serve: (call) => serve($, call),
			code,
		});

		return isError ? { deny: text } : { result: [{ type: "text", text }] };
	});

	on("session.end", async ($, e, next) => {
		const address = (await $.store.get(addressKey(e.sessionId))) as Address | undefined;

		if (address) {
			await $.store.delete(addressKey(e.sessionId));
			await $.process.run(["kill", String(address.pid)]).catch(() => {
				/* Already gone; nothing here is worth failing a session's end over. */
			});
		}

		return next(e);
	});
}

/*
 * The store is the plugin's, not the session's, and it outlives both: so the address is
 * kept under the session that started the daemon. A daemon holds an in-memory filesystem
 * the sandboxed code writes to, and one session's scratch is not another's.
 */
function addressKey(sessionId: string): string {
	return `address:${sessionId}`;
}

/* The whole of what the sandbox may do to the host, each one an event of its own. */
function answer($: EngineInterface, call: Call): Promise<unknown> {
	const [path, text] = call.args as [string, string];

	if (call.op === "fs.read") return $.fs.read(path);
	if (call.op === "fs.write") return $.fs.write(path, text);
	if (call.op === "fs.list") return $.fs.list(path);
	if (call.op === "fs.exists") return $.fs.exists(path);
	if (call.op === "fs.stat") return $.fs.stat(path);

	if (call.op === "process.run") {
		const [argv, init] = call.args as [string[], Parameters<typeof $.process.run>[1]];

		return $.process.run(argv, init);
	}

	throw new Error(`the codemode mod has no answer for ${call.op}`);
}

/* A refusal is the call's answer, thrown where the code made the call, not the run's end. */
async function serve($: EngineInterface, call: Call): Promise<Answer> {
	try {
		return { id: call.id, value: await answer($, call) };
	} catch (error) {
		return { id: call.id, error: error instanceof Error ? error.message : String(error) };
	}
}

async function post(
	$: EngineInterface,
	address: Address,
	request: { path: string; payload: unknown },
): Promise<Record<string, unknown>> {
	const answered = await $.http.fetch(`http://127.0.0.1:${address.port}${request.path}`, {
		method: "POST",
		headers: { authorization: `Bearer ${address.token}`, "content-type": "application/json" },
		body: JSON.stringify(request.payload),
	});

	if (!answered.ok) {
		throw new Error(`the codemode daemon answered ${answered.status}: ${answered.text}`);
	}

	return JSON.parse(answered.text) as Record<string, unknown>;
}

/* Answers with the daemon's own process id, so a port another program holds is not taken for it. */
async function running($: EngineInterface, port: number): Promise<number | undefined> {
	try {
		const answered = await $.http.fetch(`http://127.0.0.1:${port}/health`);

		return answered.ok ? (JSON.parse(answered.text) as { pid: number }).pid : undefined;
	} catch {
		return undefined;
	}
}

/* The address the daemon writes once it is listening; until it is there, there is nothing to talk to. */
async function addressWhenReady($: EngineInterface, file: string): Promise<Address | undefined> {
	const written = (await $.fs.exists(file)) ? await $.fs.read(file) : undefined;

	if (written === undefined) return undefined;

	const address = JSON.parse(written) as Address;

	return (await running($, address.port)) === address.pid ? address : undefined;
}

/* Detached, because $.process.run waits for what it starts. */
async function spawnDaemon($: EngineInterface, file: string): Promise<void> {
	await $.process.run([
		"sh",
		"-c",
		'setsid "$1" "$2" "$3" >/dev/null 2>&1 </dev/null &',
		"sh",
		"node",
		`${$.plugin.root}/../src/daemon-main.ts`,
		file,
	]);
}

/* Waits for the daemon to be listening and to have written where. */
async function waitForDaemon($: EngineInterface, file: string): Promise<Address> {
	for (let attempt = 0; attempt < startupTries; attempt += 1) {
		await $.clock.sleep(startupWaitMs);

		const address = await addressWhenReady($, file);

		if (address) return address;
	}

	throw new Error(`the codemode daemon did not start: no address at ${file}`);
}

/* The sandbox runs in a process of its own, because a hooks module has no Node. */
async function daemonOf($: EngineInterface): Promise<Address> {
	const sessionId = await $.session.id();
	const remembered = (await $.store.get(addressKey(sessionId))) as Address | undefined;

	if (remembered && (await running($, remembered.port)) === remembered.pid) return remembered;

	const file = addressPath({
		runtimeDir: (await $.env.get("XDG_RUNTIME_DIR")) ?? (await $.env.get("TMPDIR")),
		sessionId,
	});

	await spawnDaemon($, file);

	const address = await waitForDaemon($, file);

	await $.store.set(addressKey(sessionId), address);

	return address;
}
