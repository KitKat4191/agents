import assert from "node:assert/strict";
import { test } from "node:test";

import { prepare } from "./module.ts";

const capabilities = { state: ["readFile", "glob"], sandbox: ["readFile", "readdir"], codemode: ["sh"] };

function fault(code: string) {
	const prepared = prepare(code, capabilities);

	return "error" in prepared ? prepared.error : undefined;
}

function source(code: string) {
	const prepared = prepare(code, capabilities);

	return "source" in prepared ? prepared.source : prepared.error;
}

test("passes a module that imports a capability and exports a default function", () => {
	const code =
		'import { readFile } from "state";\n\nexport default async () => readFile({ path: "/x" });';

	assert.equal(source(code), code);
});

test("strips a markdown fence", () => {
	const fence = String.fromCodePoint(96).repeat(3);

	assert.equal(
		source(`${fence}js\nexport default async () => 42;\n${fence}`),
		"export default async () => 42;",
	);
});

test("reports a syntax error with its position", () => {
	assert.equal(
		fault("export default async function () {\n\tconst = 1;\n}"),
		"the code is not valid JavaScript: Unexpected token (2:7)",
	);
});

test("rejects a module with no default export", () => {
	assert.equal(
		fault("6 * 7"),
		'the code must be an ES module with a default export, e.g. "export default async function () { ... }"',
	);
});

test("rejects an import from anything but a capability", () => {
	assert.equal(
		fault('import { readFileSync } from "node:fs";\n\nexport default async () => readFileSync;'),
		'no capability module named "node:fs" (available: state, sandbox, codemode)',
	);
});

test("rejects an import of a name the capability does not export", () => {
	assert.equal(
		fault('import { nope } from "state";\n\nexport default async () => nope;'),
		'"state" has no export named "nope"',
	);
});

test("rejects a default import from a capability", () => {
	assert.equal(
		fault('import state from "state";\n\nexport default async () => state;'),
		'"state" has no default export; import the methods by name',
	);
});

test("accepts a namespace import from a capability", () => {
	const code =
		'import * as state from "state";\n\nexport default async () => state.glob({ pattern: "*" });';

	assert.equal(source(code), code);
});

test("rejects await at module top level", () => {
	const code = [
		'import { readFile } from "state";',
		"",
		'const body = await readFile({ path: "/x" });',
		"",
		"export default async () => body;",
	].join("\n");

	assert.equal(
		fault(code),
		"await is not allowed at module top level; move it inside the default export",
	);
});

test("leaves await inside a nested function alone", () => {
	const code = [
		'import { readFile } from "state";',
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
