import { registerHooks } from "node:module";

import { FileSystemStateBackend } from "@cloudflare/shell";

import type { ResolvedProvider } from "./executor.ts";
import { NodeFileSystem } from "./node-fs.ts";

/*
 * @cloudflare/shell's ToolProvider entry reaches @cloudflare/codemode's index, which
 * imports cloudflare:workers at module scope — workerd's built-in module, unresolvable
 * in Node. Nothing on the path to stateToolsFromBackend touches these three classes,
 * so standing in for them is enough. See docs/gotchas.md.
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
const { resolveProvider } = await import("@cloudflare/codemode");
const { stateToolsFromBackend } = await import("@cloudflare/shell/workers");

export function stateProvider(): ResolvedProvider {
	const backend = new FileSystemStateBackend(new NodeFileSystem());

	return resolveProvider(stateToolsFromBackend(backend));
}
