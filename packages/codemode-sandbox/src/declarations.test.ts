import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { promisify } from "node:util";

import { declarations, discard, paths, provision } from "./filesystems.ts";

const run = promisify(execFile);
const compiler = join(import.meta.dirname, "..", "node_modules", ".bin", "tsc");

await provision();

const published = await readFile(join(paths.declarations, "virtual-fs.d.ts"), "utf8");

const directories: string[] = [];

after(async () => {
	await discard();
	await Promise.all(directories.map((directory) => rm(directory, { recursive: true })));
});

/*
 * The declarations are only real if a compiler can resolve them, so this asks one. Everything
 * below runs `tsc` over the published file and a module that imports from "virtual:fs".
 */
async function typecheck(probe: string): Promise<string> {
	const directory = await mkdtemp(join(tmpdir(), "codemode-types-"));

	directories.push(directory);

	await writeFile(join(directory, "capabilities.d.ts"), published);
	await writeFile(join(directory, "probe.ts"), probe);

	try {
		await run(
			compiler,
			[
				"--noEmit",
				"--strict",
				"--target",
				"esnext",
				"--module",
				"esnext",
				"--moduleResolution",
				"bundler",
				"capabilities.d.ts",
				"probe.ts",
			],
			{ cwd: directory },
		);

		return "";
	} catch (error) {
		return (error as { stdout?: string }).stdout ?? String(error);
	}
}

test("a module that imports the capability by name compiles", async () => {
	assert.equal(
		await typecheck(`import { readFile, searchFiles } from "virtual:fs";

export const text: Promise<string> = readFile({ path: "/x" });
export const hits = searchFiles({ pattern: "*", query: "x", options: { caseSensitive: true } });
`),
		"",
	);
});

test("an import of a name the module does not export is refused", async () => {
	const output = await typecheck(`import { nope } from "virtual:fs";

export const value = nope;
`);

	assert.match(output, /has no exported member 'nope'/u);
});

test("a wrong argument is refused", async () => {
	const output = await typecheck(`import { readFile } from "virtual:fs";

export const text = readFile({ paths: "/x" });
`);

	assert.match(output, /'paths'/u);
});

test("a wrong return type is refused", async () => {
	const output = await typecheck(`import { readFile } from "virtual:fs";

export const count: Promise<number> = readFile({ path: "/x" });
`);

	assert.match(output, /Promise<string>/u);
});

/* The namespace import the bootstrap shows off still reads as the whole module. */
test("a namespace import sees every method", async () => {
	assert.equal(
		await typecheck(`import * as state from "virtual:fs";

export const text: Promise<string> = state.readFile({ path: "/x" });
`),
		"",
	);
});

test("declares the module itself, not a namespace shaped like one", () => {
	const types = [
		`// ── state object ${"─".repeat(6)}`,
		"",
		"// Every method takes a single object argument, e.g. state.readFile({ path }).",
		"",
		"declare const state: {",
		"  /** Read a file. */",
		"  readFile(args: { path: string }): Promise<string>;",
		"};",
		"",
	].join("\n");

	assert.equal(
		declarations({
			name: "virtual:probe",
			namespace: "probe",
			types,
			methods: ["readFile"],
		}),
		[
			'// Declarations for the module "virtual:probe". Every name below is one you import:',
			'// import { readFile } from "virtual:probe".',
			"",
			'declare module "virtual:probe" {',
			`\t// ── probe object ${"─".repeat(6)}`,
			"",
			"\t// Every method takes a single object argument, e.g. readFile({ path }).",
			"",
			"\tconst probe: {",
			"\t  /** Read a file. */",
			"\t  readFile(args: { path: string }): Promise<string>;",
			"\t};",
			"",
			"\texport const readFile: typeof probe.readFile;",
			"}",
			"",
		].join("\n"),
	);
});
