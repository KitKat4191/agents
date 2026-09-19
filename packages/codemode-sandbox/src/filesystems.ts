import { FileSystemStateBackend, InMemoryFs } from "@cloudflare/shell";

import { resolveProvider, stateToolsFromBackend } from "./codemode.ts";
import { exportable } from "./exportable.ts";
import type { ResolvedProvider } from "./executor.ts";
import { NodeFileSystem } from "./node-fs.ts";

const host = stateToolsFromBackend(new FileSystemStateBackend(new NodeFileSystem()));
const memory = new InMemoryFs();
const sandbox = stateToolsFromBackend(new FileSystemStateBackend({ fs: memory }));

export function stateProvider(): ResolvedProvider {
	return resolveProvider(host);
}

export function sandboxProvider(): ResolvedProvider {
	return resolveProvider({ ...sandbox, name: "sandbox" });
}

interface Module {
	/* The specifier a module is imported by. */
	name: string;
	/* The identifier its declarations declare, since "virtual:state" is not a valid one. */
	namespace: string;
	description: string;
	types: string;
	/* The names it exports, which is the list the isolate's own module is generated from. */
	methods: string[];
}

/*
 * @cloudflare/shell writes one set of declarations, naming "state" in the section banner, the
 * example call and the declared object itself. The sandbox filesystem serves that same stdlib,
 * so a module published under another name has to have those lines say so — and inside an
 * ambient module nothing may carry a `declare` of its own.
 */
function declaredAs(types: string, name: string): string {
	const heading = `// ── ${name} object `;
	const renamed = new Map([
		[
			"// Every method takes a single object argument, e.g. state.readFile({ path }).",
			"// Every method takes a single object argument, e.g. readFile({ path }).",
		],
		["declare const state: {", `const ${name}: {`],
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
 * What a module's index.d.ts says. It is a real module declaration, so the names it exports are
 * the names the module exports: both lists are `methods`, which is also what the isolate's own
 * copy of the module is generated from. Reading this is reading the module.
 */
export function declarations(module: Module): string {
	const body = declaredAs(module.types, module.namespace)
		.split("\n")
		.map((line) => (line === "" ? "" : `\t${line}`));
	const exported = module.methods.map(
		(method) => `\texport const ${method}: typeof ${module.namespace}.${method};`,
	);

	return [
		`// Declarations for the module "${module.name}". Every name below is one you import:`,
		`// import { ${module.methods[0]} } from "${module.name}".`,
		"",
		`declare module "${module.name}" {`,
		...body,
		...exported,
		"}",
		"",
	].join("\n");
}

/*
 * A module's home on the sandbox filesystem, laid out the way Node would: the directory
 * a bare specifier resolves to, a package.json naming it, and the declarations its
 * "types" field points at. Reading it is how the agent learns what it can import.
 */
export async function publish(module: Module): Promise<void> {
	const home = `/node_modules/${module.name}`;
	const manifest = { name: module.name, description: module.description, types: "index.d.ts" };

	await memory.writeFile(`${home}/package.json`, `${JSON.stringify(manifest, undefined, "\t")}\n`);
	await memory.writeFile(`${home}/index.d.ts`, declarations(module));
}

await memory.mkdir("/workspace", { recursive: true });

const stateMethods = exportable(Object.keys(stateProvider().fns));
const sandboxMethods = exportable(Object.keys(sandboxProvider().fns));

await publish({
	name: "virtual:state",
	namespace: "state",
	description: "The host filesystem, under the permissions of the user running the server.",
	types: host.types ?? "",
	methods: stateMethods,
});

await publish({
	name: "virtual:sandbox",
	namespace: "sandbox",
	description: "This filesystem: in memory, never on the host disk, and kept between calls.",
	types: sandbox.types ?? "",
	methods: sandboxMethods,
});
