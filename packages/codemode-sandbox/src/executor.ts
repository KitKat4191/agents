import { Miniflare } from "miniflare";

import { pack, unpack } from "./bytes.ts";
import { banner, register } from "./filesystems.ts";
import { exportsTag, prepare } from "./module.ts";

const defaultTimeoutMs = 120_000;
const backstopGraceMs = 30_000;
const compatibilityDate = "2026-01-01";

/* What `virtual:content` exports: each wraps a value so the front end knows how to draw it. */
const contentTags = ["code", "diff", "markdown", "text", "image"];

register({
	name: "virtual:content",
	namespace: "content",
	methods: contentTags,
	types: [
		banner("content"),
		"",
		"// Each tag marks a value as what it is, so a front end draws it as that rather than guessing.",
		"",
		"const content: {",
		"  /** Source, highlighted as `language` — TypeScript unless another is named. */",
		"  code(value: string, options?: { language?: string }): unknown;",
		"  /** A unified diff, drawn through the diff renderer. */",
		"  diff(value: string): unknown;",
		"  /** Markdown, drawn as prose rather than as the markup it is written in. */",
		"  markdown(value: string): unknown;",
		"  /** Text, drawn as the module wrote it. */",
		"  text(value: string): unknown;",
		"  /**",
		"   * Base64 image data, drawn as a picture where the surface can draw one. Data that is",
		"   * not base64 leaves as the text saying so, rather than taking the result with it.",
		"   */",
		"  image(value: string, options?: { mimeType?: string; alt?: string }): unknown;",
		"};",
		"",
	].join("\n"),
});

/*
 * Where a call's time went. Only the host can tell these apart: it parses the module, waits on
 * the isolate, and serves every capability the isolate calls back for.
 */
export interface Timing {
	/* Parsing and rewriting the module, before anything ran. */
	prepared: number;
	/* Serving the isolate's capability calls — the part that is the host's own work. */
	host: number;
	/* From the call arriving to its answer, the other two included. */
	total: number;
}

export interface ExecuteResult {
	result: unknown;
	error?: string;
	logs?: string[];
	timing?: Timing;
	/* True when `result` is the module's named exports rather than one value it returned. */
	exports?: boolean;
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

/*
 * The rewrite wraps named exports so the host can tell them from a value a default export
 * returned. The wrapper is between those two and goes no further: a caller sees the exports.
 */
function unwrapped(result: unknown): { result?: unknown; exports?: boolean } {
	if (typeof result !== "object" || result === null || !(exportsTag in result)) return {};

	return { result: (result as Record<string, unknown>)[exportsTag], exports: true };
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export class Sandbox {
	readonly #timeoutMs: number;
	readonly #configured: ResolvedProvider[];
	#runtime: Miniflare | undefined;
	#providers: ResolvedProvider[] = [];
	/* Calls take their turn, so one accumulator is one call's worth of capability time. */
	#hostMs = 0;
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
		const started = this.#began(providers);
		const names = this.#names();
		const prepared = prepare(code, { ...names, ...(args ? { arguments: Object.keys(args) } : {}) });
		const preparedMs = Date.now() - started;

		if ("error" in prepared) return { result: undefined, error: prepared.error };

		try {
			const answer = await this.#dispatch(prepared.source, names, args);

			return {
				...answer,
				...unwrapped(answer.result),
				timing: { prepared: preparedMs, host: this.#hostMs, total: Date.now() - started },
			};
		} catch (error) {
			await this.dispose();
			return { result: undefined, error: errorText(error) };
		}
	}

/* The providers this call stands on, a fresh host clock, and the moment it began. */
	#began(providers: ResolvedProvider[]): number {
		this.#providers = [...this.#configured, ...providers];
		this.#hostMs = 0;

		return Date.now();
	}

	/* What a module may import, by provider: the capabilities standing on this call's isolate. */
	#names(): Record<string, string[]> {
		return {
			...Object.fromEntries(
				this.#providers.map((provider) => [provider.name, Object.keys(provider.fns)]),
			),
			content: contentTags,
		};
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
		const started = Date.now();

		try {
			if (!fn) throw new Error(`unknown capability ${provider}.${method}`);

			const value = await fn(...(unpack(args) as unknown[]));

			return Response.json({ value: pack(value) });
		} catch (error) {
			return Response.json({ error: errorText(error) });
		} finally {
			this.#hostMs += Date.now() - started;
		}
	}
}
