import assert from "node:assert/strict";
import { after, test } from "node:test";

import { Sandbox } from "./executor.ts";

const sandbox = new Sandbox({ timeoutMs: 30_000 });

after(async () => {
	await sandbox.dispose();
});

/* Every answer carries where its time went; these tests are about the answer. */
async function answered(code: string) {
	const outcome = await sandbox.execute(code, []);

	const carried = new Set(["timing", "exports"]);

	return Object.fromEntries(Object.entries(outcome).filter(([key]) => !carried.has(key)));
}

/*
 * A module that awaits at its top level is rewritten so the work runs inside a handler. What the
 * module exported above the first await stays at module scope, and is part of the answer just the
 * same — naming only what moved dropped it silently.
 */
test("answers with an export declared before the first await", async () => {
	const code = [
		"export const collected = [];",
		"",
		"const seen = await Promise.resolve(21);",
		"",
		"collected.push(seen * 2);",
	].join("\n");

	assert.deepEqual(await answered(code), { result: { collected: [42] }, logs: [] });
});

/* Named like any other export; the function itself is what JSON drops on the way back. */
test("runs a module whose exported function sits above the first await", async () => {
	const code = ["export function early() {", "\treturn 1;", "}", "", "await Promise.resolve(1);"].join("\n");

	assert.deepEqual(await answered(code), { result: {}, logs: [] });
});

/* Wherever it was written, the default export is what the handler calls. */
test("calls a default export declared above a top-level await", async () => {
	const code = ["export default async function () {", "\treturn 42;", "}", "", "await Promise.resolve(1);"].join(
		"\n",
	);

	assert.deepEqual(await answered(code), { result: 42, logs: [] });
});

test("refuses a default export that is not a function, rewritten or not", async () => {
	const code = ["const value = [await Promise.resolve(1)];", "", "export default value;"].join("\n");

	assert.deepEqual(await answered(code), {
		error: "the default export must be a function",
		logs: [],
	});
});
