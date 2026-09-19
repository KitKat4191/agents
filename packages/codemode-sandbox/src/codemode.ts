import { registerHooks } from "node:module";

/*
 * @cloudflare/shell's ToolProvider entry reaches @cloudflare/codemode's index, which imports
 * cloudflare:workers at module scope — workerd's built-in module, unresolvable in Node. Nothing
 * on the path to what we take from it touches these three classes, so standing in for them is
 * enough. Every import of the package goes through here, because a static one anywhere else
 * resolves before this hook is registered. See docs/gotchas.md.
 */
const workersModule = `data:text/javascript,${encodeURIComponent(
	"export class DurableObject {}; export class RpcTarget {}; export class WorkerEntrypoint {};",
)}`;

registerHooks({
	resolve: (specifier, context, next) =>
		specifier === "cloudflare:workers"
			? { url: workersModule, shortCircuit: true }
			: next(specifier, context),
});

/* Dynamic so the hook above is registered before the specifier is resolved. */
export const { resolveProvider, truncateResponse, truncateResult } = await import("@cloudflare/codemode");

export const { stateToolsFromBackend } = await import("@cloudflare/shell/workers");
