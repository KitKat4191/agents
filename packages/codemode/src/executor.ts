import { Miniflare } from "miniflare";

const defaultTimeoutMs = 120_000;
const backstopGraceMs = 30_000;
const compatibilityDate = "2026-01-01";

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

	constructor(options: { timeoutMs?: number; providers?: ResolvedProvider[] } = {}) {
		this.#timeoutMs = options.timeoutMs ?? defaultTimeoutMs;
		this.#configured = options.providers ?? [];
	}

	execute = async (code: string, providers: ResolvedProvider[]): Promise<ExecuteResult> => {
		this.#providers = [...this.#configured, ...providers];

		try {
			return await this.#dispatch(code);
		} catch (error) {
			await this.dispose();
			return { result: undefined, error: errorText(error) };
		}
	};

	async dispose(): Promise<void> {
		await this.#runtime?.dispose();
		this.#runtime = undefined;
	}

	async #dispatch(code: string): Promise<ExecuteResult> {
		const names = Object.fromEntries(
			this.#providers.map((provider) => [provider.name, Object.keys(provider.fns)]),
		);
		const response = await this.#instance().dispatchFetch("http://sandbox/", {
			method: "POST",
			body: JSON.stringify({ code, names, timeoutMs: this.#timeoutMs }),
			signal: AbortSignal.timeout(this.#timeoutMs + backstopGraceMs),
		});

		const body = await response.text();
		try {
			return JSON.parse(body) as ExecuteResult;
		} catch {
			return { result: undefined, error: body.trim() };
		}
	}

	#instance(): Miniflare {
		this.#runtime ??= new Miniflare({
			compatibilityDate,
			modules: true,
			scriptPath: new URL("../dist/gateway.js", import.meta.url).pathname,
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
			return Response.json({ value: await fn(...args) });
		} catch (error) {
			return Response.json({ error: errorText(error) });
		}
	}
}
