import { registerHooks } from "node:module";

import { FileSystemStateBackend, InMemoryFs } from "@cloudflare/shell";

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

const host = stateToolsFromBackend(new FileSystemStateBackend(new NodeFileSystem()));
const memory = new InMemoryFs();
const sandbox = stateToolsFromBackend(new FileSystemStateBackend({ fs: memory }));

export function stateProvider(): ResolvedProvider {
	return resolveProvider(host);
}

export function sandboxProvider(): ResolvedProvider {
	return resolveProvider({ ...sandbox, name: "sandbox" });
}

/*
 * @cloudflare/shell writes one set of declarations, naming "state" in the section banner,
 * the example call and the declared object itself. The sandbox filesystem serves that same
 * stdlib, so a module published under another name has to have those three lines say so.
 */
function declaredAs(types: string, name: string): string {
	const heading = `// ── ${name} object `;
	const renamed = new Map([
		[
			"// Every method takes a single object argument, e.g. state.readFile({ path }).",
			`// Every method takes a single object argument, e.g. ${name}.readFile({ path }).`,
		],
		["declare const state: {", `declare const ${name}: {`],
	]);

	return types
		.split("\n")
		.map((line) =>
			line.startsWith("// ── state object ")
				? heading + "─".repeat(line.length - heading.length)
				: (renamed.get(line) ?? line),
		)
		.join("\n");
}

/*
 * A module's home on the sandbox filesystem, laid out the way Node would: the directory
 * a bare specifier resolves to, a package.json naming it, and the declarations its
 * "types" field points at. Reading it is how the agent learns what it can import.
 */
/*
 * `name` is the specifier a module is imported by; `namespace` is the identifier its declarations
 * declare. They differ because `virtual:state` names a host binding but is not a valid identifier.
 */
export async function publish(module: {
	name: string;
	namespace: string;
	description: string;
	types: string;
}): Promise<void> {
	const home = `/node_modules/${module.name}`;
	const manifest = { name: module.name, description: module.description, types: "index.d.ts" };
	const header = [
		`// Declarations for the module "${module.name}". The namespace below is how they read;`,
		`// every member of it is a name you import: import { one, another } from "${module.name}".`,
		"",
		"",
	].join("\n");

	await memory.writeFile(`${home}/package.json`, `${JSON.stringify(manifest, undefined, "\t")}\n`);
	await memory.writeFile(`${home}/index.d.ts`, header + declaredAs(module.types, module.namespace));
}

await memory.mkdir("/workspace", { recursive: true });

await publish({
	name: "virtual:state",
	namespace: "state",
	description: "The host filesystem, under the permissions of the user running the server.",
	types: host.types ?? "",
});

await publish({
	name: "virtual:sandbox",
	namespace: "sandbox",
	description: "This filesystem: in memory, never on the host disk, and kept between calls.",
	types: sandbox.types ?? "",
});
