import { randomBytes, randomUUID } from "node:crypto";
import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { type IncomingMessage, type Server, type ServerResponse, createServer } from "node:http";
import { dirname } from "node:path";

import { type Ask, Broker, type BrokerAnswer, type BrokerRequest } from "./broker.ts";
import type { ExecuteResult } from "./executor.ts";
import { render } from "./render.ts";

export interface DaemonAddress {
	port: number;
	token: string;
	file: string;
}

export type DaemonStep =
	| { kind: "calls"; calls: BrokerRequest[] }
	| { kind: "waiting" }
	| { kind: "done"; text: string; isError: boolean };

export interface DaemonOptions {
	execute: (code: string, ask: Ask) => Promise<ExecuteResult>;
	addressFile: string;
	stepTimeoutMs?: number;
}

interface Run {
	id: string;
	broker: Broker;
	outcome: ExecuteResult | undefined;
	finished: Promise<void>;
}

const defaultStepTimeoutMs = 5000;
const tokenBytes = 32;
const addressFileMode = 0o600;
const answered = 200;
const badRequest = 400;
const unauthorized = 401;
const notFound = 404;

function failureText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => {
		setTimeout(resolve, ms).unref();
	});
}

async function body(request: IncomingMessage): Promise<Record<string, unknown>> {
	const chunks: Buffer[] = [];

	for await (const chunk of request) chunks.push(chunk as Buffer);

	const text = Buffer.concat(chunks).toString("utf8");

	return text === "" ? {} : (JSON.parse(text) as Record<string, unknown>);
}

/*
 * The sandbox, driven from outside the process. `$` only goes one way — the mod calls the
 * host, never the other way about — so a capability call cannot be pushed to the mod; the
 * run suspends instead, and each step hands up what it is waiting for and carries the
 * answers back down. One run at a time: the bridge out of workerd carries no run of its
 * own, so two at once could not be told apart. See docs/architecture.md.
 */
export class Daemon {
	readonly #execute: DaemonOptions["execute"];
	readonly #addressFile: string;
	readonly #stepTimeoutMs: number;
	readonly #runs = new Map<string, Run>();
	readonly #token = randomBytes(tokenBytes).toString("base64url");
	#queue: Promise<void> = Promise.resolve();
	#server: Server | undefined;
	#lastRequestAt = Date.now();

	constructor(options: DaemonOptions) {
		this.#execute = options.execute;
		this.#addressFile = options.addressFile;
		this.#stepTimeoutMs = options.stepTimeoutMs ?? defaultStepTimeoutMs;
	}

	async start(): Promise<DaemonAddress> {
		const server = createServer((request, response) => {
			void this.#answer(request, response);
		});

		this.#server = server;

		const port = await new Promise<number>((resolve, reject) => {
			server.once("error", reject);
			server.listen(0, "127.0.0.1", () => {
				const address = server.address();

				if (address === null || typeof address === "string") {
					reject(new Error("the daemon was given no port"));
					return;
				}

				resolve(address.port);
			});
		});

		const address = { port, token: this.#token, file: this.#addressFile };

		await mkdir(dirname(this.#addressFile), { recursive: true });
		await writeFile(
			this.#addressFile,
			JSON.stringify({ port, token: this.#token, pid: process.pid }),
			{ mode: addressFileMode },
		);
		await chmod(this.#addressFile, addressFileMode);

		return address;
	}

	async stop(): Promise<void> {
		const server = this.#server;

		this.#server = undefined;

		if (server) {
			server.closeAllConnections();
			await new Promise<void>((resolve) => {
				server.close(() => resolve());
			});
		}

		await rm(this.#addressFile, { force: true });
	}

	startRun(code: string): string {
		const broker = new Broker();
		const run: Run = { id: randomUUID(), broker, outcome: undefined, finished: Promise.resolve() };

		run.finished = new Promise<void>((settled) => {
			this.#queue = this.#queue.then(async () => {
				run.outcome = await this.#execute(code, broker.ask).catch((error: unknown) => ({
					result: undefined,
					error: failureText(error),
				}));
				settled();
			});
		});

		this.#runs.set(run.id, run);

		return run.id;
	}

	async step(runId: string, answers: readonly BrokerAnswer[]): Promise<DaemonStep> {
		const run = this.#runs.get(runId);

		if (!run) throw new Error(`no run ${runId}`);

		if (answers.length > 0) run.broker.settle(answers);

		await this.#settleOrWait(run);

		const { outcome } = run;

		if (outcome) {
			this.#runs.delete(runId);

			return { kind: "done", ...render(outcome) };
		}

		const calls = run.broker.take();

		return calls.length > 0 ? { kind: "calls", calls } : { kind: "waiting" };
	}

	/* Until the run has something to say, or has nothing to say for long enough. */
	async #settleOrWait(run: Run): Promise<void> {
		if (run.outcome) return;

		await Promise.race([run.finished, run.broker.waitForWork(), sleep(this.#stepTimeoutMs)]);
	}

	/* How long since anyone asked anything: what tells a daemon its session has gone. */
	idleFor(): number {
		return Date.now() - this.#lastRequestAt;
	}

	async #answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
		this.#lastRequestAt = Date.now();

		const { status, payload } = await this.#reply(request);

		response.writeHead(status, { "content-type": "application/json" });
		response.end(JSON.stringify(payload));
	}

	async #reply(request: IncomingMessage): Promise<{ status: number; payload: unknown }> {
		if (request.url === "/health") return { status: answered, payload: { pid: process.pid } };

		if (request.headers.authorization !== `Bearer ${this.#token}`) {
			return { status: unauthorized, payload: { error: "unauthorized" } };
		}

		try {
			return { status: answered, payload: await this.#route(request.url, await body(request)) };
		} catch (error) {
			const message = failureText(error);
			const isMissing = message.startsWith("no run ") || message.startsWith("no route ");

			return { status: isMissing ? notFound : badRequest, payload: { error: message } };
		}
	}

	#route(url: string | undefined, input: Record<string, unknown>): Promise<unknown> {
		if (url === "/run") return Promise.resolve({ runId: this.startRun(String(input.code ?? "")) });

		if (url === "/step") {
			return this.step(String(input.runId), (input.answers ?? []) as BrokerAnswer[]);
		}

		throw new Error(`no route ${url ?? ""}`);
	}
}
