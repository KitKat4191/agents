import assert from "node:assert/strict";
import { test } from "node:test";

import { prepare } from "./module.ts";

const capabilities = { fs: ["readFile", "glob"], codemode: ["sh"] };

function fault(code: string) {
	const prepared = prepare(code, capabilities);

	return "error" in prepared ? prepared.error : undefined;
}

function source(code: string) {
	const prepared = prepare(code, capabilities);

	return "source" in prepared ? prepared.source : prepared.error;
}

function rewritten(code: string): string {
	const prepared = prepare(code, capabilities);

	if ("error" in prepared) throw new Error(prepared.error);

	return prepared.source;
}

function lineOf(rows: string[], needle: string): number {
	return rows.findIndex((row) => row.includes(needle)) + 1;
}

test("passes a module that imports a capability and exports a default function", () => {
	const code =
		'import { readFile } from "virtual:fs";\n\nexport default async () => readFile({ path: "/x" });';

	assert.equal(source(code), code);
});

test("strips a markdown fence", () => {
	const fence = String.fromCodePoint(96).repeat(3);

	assert.equal(
		source(`${fence}js\nexport default async () => 42;\n${fence}`),
		"export default async () => 42;",
	);
});

/*
 * The position names a line of a module that exists only inside the call that sent it, so a
 * caller counting to it is counting its own paste. The line itself costs one line to say.
 */
test("reports a syntax error with its position, and the line it is on", () => {
	assert.equal(
		fault("export default async function () {\n\tconst = 1;\n}"),
		"the code is not valid JavaScript: Unexpected token (2:7)\n2 | \tconst = 1;",
	);
});

/*
 * A default export is optional: a module that is a list of statements answers with what it
 * exports, and one that exports a function has it called instead.
 */
test("accepts a module with no default export", () => {
	assert.equal(fault('import { readFile } from "virtual:fs";\n\nawait readFile({ path: "/x" });'), undefined);
});

test("rejects an import from anything but a capability", () => {
	assert.equal(
		fault('import { readFileSync } from "node:fs";\n\nexport default async () => readFileSync;'),
		'no capability module named "node:fs" (available: virtual:fs, virtual:codemode)',
	);
});

test("rejects an import of a name the capability does not export", () => {
	assert.equal(
		fault('import { nope } from "virtual:fs";\n\nexport default async () => nope;'),
		'"virtual:fs" has no export named "nope"',
	);
});

test("rejects a default import from a capability", () => {
	assert.equal(
		fault('import state from "virtual:fs";\n\nexport default async () => state;'),
		'"virtual:fs" has no default export; import the methods by name',
	);
});

test("accepts a namespace import from a capability", () => {
	const code =
		'import * as state from "virtual:fs";\n\nexport default async () => state.glob({ pattern: "*" });';

	assert.equal(source(code), code);
});

/*
 * Workerd allows top-level await; what it refuses is asynchronous I/O in module scope, which a
 * capability call is. The rewrite moves the work into a handler, which is what it insists on.
 */
test("allows await at module top level", () => {
	const code = [
		"const value = await Promise.resolve(7);",
		"",
		"export default async function () {",
		"\treturn value * 6;",
		"}",
	].join("\n");

	assert.equal(fault(code), undefined);
});

test("leaves await inside a nested function alone", () => {
	const code = [
		'import { readFile } from "virtual:fs";',
		"",
		"function load(path) {",
		"\treturn (async () => await readFile({ path }))();",
		"}",
		"",
		"export default async function () {",
		'\treturn load("/x");',
		"}",
	].join("\n");

	assert.equal(source(code), code);
});

test("names an export declared above the first await in the answer", () => {
	const code = ["export function early() {", "\treturn 1;", "}", "", "await Promise.resolve(1);"].join("\n");

	assert.equal(
		rewritten(code),
		[
			"export function early() {",
			"\treturn 1;",
			"}",
			"",
			"export default async function () { await Promise.resolve(1);",
			'\treturn { "codemode/exports": { early } };',
			"}",
		].join("\n"),
	);
});

test("binds a default export the rewrite moves, without doubling its semicolon", () => {
	const code = ["const value = [await Promise.resolve(1)];", "", "export default value;"].join("\n");

	assert.equal(
		rewritten(code),
		[
			"export default async function () { const value = [await Promise.resolve(1)];",
			"",
			"const __agent = value;",
			'\tif (typeof __agent !== "function") throw new Error("the default export must be a function");',
			"\treturn __agent();",
			"}",
		].join("\n"),
	);
});

test("leaves a module without top-level await untouched", () => {
	const code = ['import { readFile } from "virtual:fs";', "", "export default async () => readFile;"].join(
		"\n",
	);

	assert.equal(rewritten(code), code);
});

test("moves top-level await into the default export", () => {
	const code = [
		'import { readFile } from "virtual:fs";',
		"",
		'const text = await readFile({ path: "/x" });',
		"",
		"export default async function () {",
		"\treturn text.length;",
		"}",
	].join("\n");
	const out = rewritten(code);

	assert.match(out, /^import \{ readFile \} from "virtual:fs";/u);
	assert.match(out, /export default async function \(\) \{ const text = await readFile/u);
});

/*
 * The rewrite splices the original text rather than rebuilding it from statements, so a line the
 * agent wrote keeps its number and the line workerd names in a stack trace is the line they read.
 */
test("keeps every line at the number the agent wrote it on", () => {
	const code = [
		'import { readFile } from "virtual:fs";',
		"",
		'const host = await readFile({ path: "/x" });',
		"",
		"export const length = host.length;",
		"",
		'throw new Error("boom");',
	].join("\n");

	const before = code.split("\n");
	const after = rewritten(code).split("\n");

	assert.equal(lineOf(after, "await readFile"), lineOf(before, "await readFile"));
	assert.equal(lineOf(after, "host.length"), lineOf(before, "host.length"));
	assert.equal(lineOf(after, "throw new Error"), lineOf(before, "throw new Error"));
});

test("keeps a named export as a module-scope binding, assigned inside", () => {
	const code = [
		'import { readFile } from "virtual:fs";',
		"",
		'export const host = await readFile({ path: "/x" });',
		"",
		"export default async function () {",
		"\treturn host;",
		"}",
	].join("\n");
	const out = rewritten(code);

	assert.match(out, /export let host;/u);
	assert.match(out, /\(host = await readFile\(\{ path: "\/x" \}\)\);/u);
});

/*
 * A module answers with what it exports. A default export is the answer on its own; otherwise the
 * named exports are, which is what makes `export const { description } = ...` read as the result.
 */
test("answers with the named exports", () => {
	const code = [
		'import { readFile } from "virtual:fs";',
		"",
		'export const host = await readFile({ path: "/x" });',
		"export const length = host.length;",
	].join("\n");
	const out = rewritten(code);

	assert.match(out, /export let host;/u);
	assert.match(out, /export let length;/u);
	assert.match(out, /\treturn \{ "codemode\/exports": \{ host, length \} \};/u);
});

test("unpacks a destructuring export into its names", () => {
	const code = [
		'import { readFile } from "virtual:fs";',
		"",
		'export const { description, version } = JSON.parse(await readFile({ path: "/p" }));',
	].join("\n");
	const out = rewritten(code);

	assert.match(out, /export let description;/u);
	assert.match(out, /export let version;/u);
	assert.match(out, /\(\{ description, version \} = JSON\.parse\(await readFile\(\{ path: "\/p" \}\)\)\);/u);
	assert.match(out, /\treturn \{ "codemode\/exports": \{ description, version \} \};/u);
});

test("answers with undefined when a module exports nothing", () => {
	const code = ['import { readFile } from "virtual:fs";', "", 'await readFile({ path: "/x" });'].join("\n");

	assert.match(rewritten(code), /\treturn undefined;/u);
});

test("still calls a default export when the module has one", () => {
	const code = [
		"const value = await Promise.resolve(7);",
		"",
		"export default async function () {",
		"\treturn value;",
		"}",
	].join("\n");

	assert.match(rewritten(code), /const __agent = async function \(\) \{/u);
});

/*
 * Every line of a moved statement is spliced as written. Indenting them put a tab inside each
 * line of a template literal, which changed the text the module built without failing anything.
 */
test("does not reindent a moved template literal", () => {
	const code = [
		'import { readFile } from "virtual:fs";',
		"",
		'const name = await readFile({ path: "/x" });',
		"",
		"const message = `hello",
		"world`;",
		"",
		"export default async function () {",
		"\treturn message + name;",
		"}",
	].join("\n");

	assert.match(rewritten(code), /^world`;$/mu);
});
