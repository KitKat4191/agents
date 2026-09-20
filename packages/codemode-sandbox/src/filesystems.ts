import { FileSystemStateBackend } from "@cloudflare/shell";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { resolveProvider, stateToolsFromBackend } from "./codemode.ts";
import { exportable } from "./exportable.ts";
import type { ResolvedProvider } from "./executor.ts";
import { NodeFileSystem } from "./node-fs.ts";

const host = stateToolsFromBackend(new FileSystemStateBackend(new NodeFileSystem()));

/*
 * The filesystem, and it is the real one: the same files a shell sees, at the same paths. There
 * is no second one to choose between, which is the whole point — a path the agent computes means
 * one thing to every capability that takes one, and to anything `sh` starts.
 */
export function fsProvider(): ResolvedProvider {
	return resolveProvider({ ...host, name: "fs" });
}

interface Module {
	/* The specifier a module is imported by. */
	name: string;
	/* The identifier its declarations declare, since "virtual:fs" is not a valid one. */
	namespace: string;
	types: string;
	/* The names it exports, which is the list the isolate's own module is generated from. */
	methods: string[];
}

/*
 * @cloudflare/shell writes its declarations around the name "state" — the section banner, the
 * example call and the declared object itself. What they describe here is the filesystem, so
 * those lines say so; and inside an ambient module nothing may carry a `declare` of its own.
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

/* The width @cloudflare/shell rules its own section banners to, so every set reads as one. */
const bannerWidth = 77;

/* The banner a declared object opens with, for a module that writes its own declarations. */
export function banner(name: string): string {
	const heading = `// ── ${name} object `;

	return heading + "─".repeat(bannerWidth - heading.length);
}

/*
 * What a module's declaration file says. It is a real module declaration, so the names it exports
 * are the names the module exports: both lists are `methods`, which is also what the isolate's own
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
 * One directory per server process, on the real disk like everything else the agent touches: the
 * scratch it is handed, and the declarations beside it. Nothing here is read-only — a read-only
 * flag is theatre beside a shell, and a deleted declaration file comes back on the next start.
 */
const home = join(tmpdir(), `codemode-${process.pid}`);

export const paths = {
	/* The agent's own directory; intermediate results belong here rather than in an answer. */
	scratch: join(home, "workspace"),
	/* One file per importable module, discoverable by listing it. */
	declarations: join(home, "declarations"),
};

/* Everything this process laid down, for a short-lived one that would rather not leave it. */
export async function discard(): Promise<void> {
	await rm(home, { recursive: true, force: true });
}

const registry: Module[] = [];

/* Registering is pure. Nothing reaches the disk until something means to serve the tool. */
export function register(module: Module): void {
	registry.push(module);
}

/*
 * Lay the two directories down and write one declaration file per registered module, named for
 * the specifier it is imported by. Called once by whoever serves the tool — doing it at module
 * scope instead left a directory behind for every process that so much as imported this file.
 */
export async function provision(): Promise<void> {
	await mkdir(paths.scratch, { recursive: true });
	await mkdir(paths.declarations, { recursive: true });

	for (const module of registry) {
		const file = join(paths.declarations, `${module.name.replace(":", "-")}.d.ts`);

		await writeFile(file, declarations(module), "utf8");
	}
}

const methods = exportable(Object.keys(fsProvider().fns));

register({
	name: "virtual:fs",
	namespace: "fs",
	types: host.types ?? "",
	methods,
});
