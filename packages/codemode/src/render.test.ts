import assert from "node:assert/strict";
import { test } from "node:test";

import YAML from "yaml";

import { render } from "./render.ts";

test("a structured result is rendered as YAML", () => {
	assert.deepEqual(render({ result: { ok: true, count: 2 } }), {
		text: "ok: true\ncount: 2\n",
		isError: false,
	});
});

test("a string result comes back as it is", () => {
	assert.deepEqual(render({ result: "export default 42\n" }), {
		text: "export default 42\n",
		isError: false,
	});
});

test("a run with no value says so rather than rendering nothing", () => {
	assert.deepEqual(render({ result: undefined }), { text: "undefined", isError: false });
});

test("an error is the whole answer, and marks the call failed", () => {
	assert.deepEqual(render({ result: undefined, error: "await is not allowed at module top level" }), {
		text: "Error: await is not allowed at module top level",
		isError: true,
	});
});

test("what the code logged comes back beside its result, as the description promises", () => {
	assert.deepEqual(render({ result: { ok: true }, logs: ["a log line", "another"] }), {
		text: "ok: true\nconsole:\n  a log line\n  another\n",
		isError: false,
	});
});

test("logs come back even when the code returned nothing", () => {
	assert.deepEqual(render({ result: undefined, logs: ["only a log"] }), {
		text: "undefined\nconsole:\n  only a log\n",
		isError: false,
	});
});

test("a result past the budget is truncated structurally, and stays within it", () => {
	const wide = Object.fromEntries(
		Array.from({ length: 400 }, (entry, index) => [`key${index}`, "x".repeat(200)]),
	);
	const { text } = render({ result: wide });
	const kept = YAML.parse(text) as Record<string, string>;

	const marker = "--- TRUNCATED ---";

	assert.ok(text.length <= 24_000, `rendered ${text.length} characters`);
	assert.ok(marker in kept, "nothing said the result had been cut");
	assert.deepEqual(
		Object.entries(kept).filter(
			([key, value]) => key !== marker && wide[key] !== value && !value.includes(marker),
		),
		[],
	);
});
