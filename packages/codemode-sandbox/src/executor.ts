import { Miniflare } from "miniflare";

import { pack, unpack } from "./bytes.ts";
import { prepare } from "./module.ts";

const defaultTimeoutMs = 120_000;
const backstopGraceMs = 30_000;
const compatibilityDate = "2026-01-01";

/* What `virtual:content` exports: each wraps a value so the front end knows how to draw it. */
const contentTags = ["code", "diff", "markdown", "text", "image"];

export interface ExecuteResult {
	result: unknown;
	error?: string;
	logs?: string[];
}

type ToolFunctions = Record<string, (...args: unknown[]) => Promise<unknown>>;

export interface ResolvedProvider {
	name: string;
	fns: ToolFunctions;
}

interface Dispatch {
	provider: string;
	method: string;
	args: unknown[];
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export class Sandbox {
	readonly #timeoutMs: number;
	readonly #configured: ResolvedProvider[];
	#runtime: Miniflare | undefined;
	#providers: ResolvedProvider[] = [];
	#queue: Promise<unknown> = Promise.resolve();

	constructor(options: { timeoutMs?: number; providers?: ResolvedProvider[] } = {}) {
		this.#timeoutMs = options.timeoutMs ?? defaultTimeoutMs;
		this.#configured = options.providers ?? [];
	}

	/*
	 * One isolate with one set of providers standing on it, so calls take their turn rather than
	 * overwrite each other's. Nothing else serialises them now that the tool is registered here.
	 */
	execute = (
		code: string,
		providers: ResolvedProvider[],
		args?: Record<string, unknown>,
	): Promise<ExecuteResult> => {
		const answer = this.#queue.then(() => this.#run(code, providers, args));

		this.#queue = answer.then(
			() => {},
			() => {},
		);

		return answer;
	};

	async #run(
		code: string,
		providers: ResolvedProvider[],
		args?: Record<string, unknown>,
	): Promise<ExecuteResult> {
		this.#providers = [...this.#configured, ...providers];

		const names = {
			...Object.fromEntries(
				this.#providers.map((provider) => [provider.name, Object.keys(provider.fns)]),
			),
			content: contentTags,
		};
		const prepared = prepare(code, { ...names, ...(args ? { arguments: Object.keys(args) } : {}) });

		if ("error" in prepared) return { result: undefined, error: prepared.error };

		try {
			return await this.#dispatch(prepared.source, names, args);
		} catch (error) {
			await this.dispose();
			return { result: undefined, error: errorText(error) };
		}
	}

	async dispose(): Promise<void> {
		await this.#runtime?.dispose();
		this.#runtime = undefined;
	}

	async #dispatch(
		code: string,
		names: Record<string, string[]>,
		args?: Record<string, unknown>,
	): Promise<ExecuteResult> {
		const response = await this.#instance().dispatchFetch("http://sandbox/", {
			method: "POST",
			body: JSON.stringify({ code, names, args, timeoutMs: this.#timeoutMs }),
			signal: AbortSignal.timeout(this.#timeoutMs + backstopGraceMs),
		});

		const body = await response.text();
		try {
			return unpack(JSON.parse(body)) as ExecuteResult;
		} catch {
			return { result: undefined, error: body.trim() };
		}
	}

	#instance(): Miniflare {
		const gateway = new URL("../dist/gateway.js", import.meta.url).pathname;

		this.#runtime ??= new Miniflare({
			compatibilityDate,
			modules: true,
			scriptPath: gateway,
			/* Workerd refuses a module path that climbs out of its own directory, and the
			   bundle no longer sits under whoever is running. See docs/gotchas.md. */
			modulesRoot: gateway.slice(0, gateway.lastIndexOf("/")),
			workerLoaders: { LOADER: {} },
			serviceBindings: { HOST: (request: Request) => this.#serve(request) },
		});
		return this.#runtime;
	}

	async #serve(request: Request): Promise<Response> {
		const { provider, method, args } = (await request.json()) as Dispatch;
		const fn = this.#providers.find((entry) => entry.name === provider)?.fns[method];

		try {
			if (!fn) throw new Error(`unknown capability ${provider}.${method}`);

			const value = await fn(...(unpack(args) as unknown[]));

			return Response.json({ value: pack(value) });
		} catch (error) {
			return Response.json({ error: errorText(error) });
		}
	}
}
