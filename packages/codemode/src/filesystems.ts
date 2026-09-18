import { registerHooks } from "node:module";

import { FileSystemStateBackend, InMemoryFs } from "@cloudflare/shell";

import type { Ask } from "./broker.ts";
import { BrokeredFileSystem } from "./brokered-fs.ts";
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
const { resolveProvider, truncateResult } = await import("@cloudflare/codemode");
const { stateToolsFromBackend } = await import("@cloudflare/shell/workers");

/* Re-exported because the resolve hook that makes the package importable at all lives here. */
export { truncateResult };

const host = stateToolsFromBackend(new FileSystemStateBackend(new NodeFileSystem()));
const memory = new InMemoryFs();
const sandbox = stateToolsFromBackend(new FileSystemStateBackend({ fs: memory }));

export function stateProvider(): ResolvedProvider {
	return resolveProvider(host);
}

/*
 * The same stdlib over the mod instead of the disk: one provider set per run, because the
 * calls a run makes are answered by the mod driving that run and nobody else.
 */
export function brokeredProviders(ask: Ask, timeoutMs: number): ResolvedProvider[] {
	const state = stateToolsFromBackend(new FileSystemStateBackend(new BrokeredFileSystem(ask)));

	return [resolveProvider(state), shellProvider(ask, timeoutMs)];
}

function shellProvider(ask: Ask, timeoutMs: number): ResolvedProvider {
	return {
		name: "codemode",
		fns: {
			sh: (...args: unknown[]) => {
				const { command, cwd } = args[0] as { command: string; cwd?: string };
				const init = cwd === undefined ? { timeoutMs } : { timeoutMs, cwd };

				return ask("process.run", ["sh", "-c", command], init);
			},
		},
	};
}

/*
 * The shell's declarations, written here rather than generated: the generator reaches them
 * only through an MCP tool's description (see docs/gotchas.md), which the mod's path has no
 * MCP server to hold, and it types the answer `unknown` where the shape is known.
 */
export const shellModule = {
	name: "codemode",
	description: "A shell on the host, for what the two filesystems cannot do.",
	types: `type ShInput = {
    /** Command line, interpreted by sh */
    command: string;
    /** Absolute working directory */
    cwd?: string;
}

type ShOutput = {
    stdout: string;
    stderr: string;
    exitCode: number;
}

declare const codemode: {
\t/**
\t * Run a shell command on the host and return its stdout, stderr and exit code.
\t * @param input.command - Command line, interpreted by sh
\t * @param input.cwd - Absolute working directory
\t */
\tsh: (input: ShInput) => Promise<ShOutput>;
}
`,
};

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
export async function publish(module: {
	name: string;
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
	await memory.writeFile(`${home}/index.d.ts`, header + declaredAs(module.types, module.name));
}

await memory.mkdir("/workspace", { recursive: true });

await publish({
	name: "state",
	description: "The host filesystem, under the permissions of the user running the server.",
	types: host.types ?? "",
});

await publish({
	name: "sandbox",
	description: "This filesystem: in memory, never on the host disk, and kept between calls.",
	types: sandbox.types ?? "",
});
