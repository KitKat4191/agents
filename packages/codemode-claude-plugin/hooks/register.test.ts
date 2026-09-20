import { describe, expect, test } from "claude-code/testing";

import { beneath, blocks, contentPart, lines, module, prose, result, row } from "./testing.ts";

describe("register", () => {
	test("the engine's row comes first, then the module, then the result", async ($, on) => {
		beneath(on);

		const drawn = await $.ui.render(row({}));

		expect(lines(drawn)).toEqual(['{"summary":"Thinking…"}', "  ⎿  "]);
		expect(blocks(drawn)).toEqual([
			{ source: module, language: "typescript", startLine: 1 },
			{ source: result, language: "yaml" },
		]);
	});

	test("the row is handed a plain name, not the seated tool id", async ($, on) => {
		on("ui.render", ($$, e) => ({
			type: "Text",
			children: [String((e.props as { tool: unknown }).tool)],
		}));

		const tree = await $.ui.render(row({}));

		expect(lines(tree)).toEqual(["code", "  ⎿  "]);
	});

	test("the engine is handed no output, so it draws the header alone", async ($, on) => {
		let handed: unknown = "unset";

		on("ui.render", ($$, e) => {
			handed = (e.props as { output?: unknown }).output;

			return { type: "Text", children: ["row"] };
		});

		await $.ui.render(row({}));

		expect(handed).toBe(undefined);
	});

	test("a long module is drawn whole, never cut", async ($, on) => {
		beneath(on);

		const long = Array.from({ length: 200 }, (entry, index) => `const line${index} = ${index};`);
		const drawn = await $.ui.render(row({ input: { code: long.join("\n") } }));

		expect(blocks(drawn)[0]?.source).toBe(long.join("\n"));
		expect(lines(drawn)).toEqual(['{"summary":"Thinking…"}', "  ⎿  "]);
	});

	test("a call still running draws the module with no result block", async ($, on) => {
		beneath(on);

		const drawn = await $.ui.render(row({ isRunning: true, output: undefined }));

		expect(blocks(drawn)).toEqual([{ source: module, language: "typescript", startLine: 1 }]);
		expect(lines(drawn)).toEqual(['{"summary":"Thinking…"}']);
	});

	/*
	 * A failed call carries no `output`: Claude Code draws the error under the header itself, from
	 * state no hook can see, and nothing suppresses it. So the row draws the module and stops.
	 */
	test("an errored call draws the module and no result block of its own", async ($, on) => {
		beneath(on);

		const tree = await $.ui.render(row({ isErrored: true, output: undefined }));

		expect(blocks(tree)).toEqual([
			{ source: module, language: "typescript", startLine: 1 },
		]);
		expect(prose(tree)).toEqual([]);
	});

	test("showCode still says whether the module is drawn", async ($, on) => {
		beneath(on);

		const asked = await $.ui.render(row({ input: { code: module, showCode: true } }));
		const refused = await $.ui.render(row({ input: { code: module, showCode: false } }));

		expect(blocks(asked)).toEqual([
			{ source: module, language: "typescript", startLine: 1 },
			{ source: result, language: "yaml" },
		]);
		/* Refused is the raw pair, and nothing in it is highlighted. */
		expect(blocks(refused)).toEqual([]);
	});

	test("a row whose input carries no code is left to the engine", async ($, on) => {
		on("ui.render", () => ({ type: "Text", children: ["drawn beneath"] }));

		const drawn = await $.ui.render(row({ input: { other: "thing" } }));

		expect(lines(drawn)).toEqual(["drawn beneath"]);
		expect(blocks(drawn)).toEqual([]);
	});
});

describe("a tagged result", () => {
	test("a tagged code part draws in the language it declared", async ($, on) => {
		beneath(on);

		const tagged = contentPart("const a = 1;", {
			"codemode/encoding": "code",
			"codemode/language": "python",
			"codemode/name": "before",
		});
		const tree = await $.ui.render(row({ output: [tagged] }));

		expect(blocks(tree)[1]).toEqual({
			source: "const a = 1;",
			language: "python",
		});
		expect(lines(tree)).toEqual(['{"summary":"Thinking…"}', "  ⎿  ", "before"]);
	});

	test("a tagged diff draws through the engine's diff renderer", async ($, on) => {
		beneath(on);

		const patch = "@@ -1 +1 @@\n-const a = 1;\n+const a = 2;";
		const tree = await $.ui.render(row({ output: [contentPart(patch, { "codemode/encoding": "diff" })] }));

		expect(blocks(tree)[1]).toEqual({ source: patch, format: "diff" });
	});

	test("every part is drawn, in the order the module exported them", async ($, on) => {
		beneath(on);

		const tree = await $.ui.render(
			row({
				output: [
					contentPart("count: 2\n", { "codemode/encoding": "yaml" }),
					contentPart("# A page", { "codemode/encoding": "markdown", "codemode/name": "page" }),
				],
			}),
		);

		expect(blocks(tree).length).toBe(2);
		expect(prose(tree)).toEqual([{ text: "# A page" }]);
	});
});

describe("the result block", () => {
	/* The server said what it is. Text is text: markup in it is content, not instruction. */
	test("a text part is drawn as text, markup and all", async ($, on) => {
		beneath(on);

		const text = "# heading\n\nprose\n";
		const part = { type: "text", text, _meta: { "codemode/encoding": "text" } };
		const tree = await $.ui.render(row({ output: [part] }));

		expect(prose(tree)).toEqual([]);
		expect(lines(tree)).toEqual(['{"summary":"Thinking…"}', "  ⎿  ", text]);
		expect(blocks(tree)).toEqual([{ source: module, language: "typescript", startLine: 1 }]);
	});

	/*
	 * A module's output is agent-written and may be malformed. `Code` refuses a diff whose hunk
	 * headers do not count, and a refused tree costs the whole row — so it is checked first.
	 */
	test("a diff whose hunk header does not count is drawn as text", async ($, on) => {
		beneath(on);

		const patch = "@@ -1,3 +1,3 @@\n const a = 1;\n-const b = 2;\n+const b = 3;";
		const tree = await $.ui.render(row({ output: [contentPart(patch, { "codemode/encoding": "diff" })] }));

		expect(blocks(tree)).toEqual([{ source: module, language: "typescript", startLine: 1 }]);
		expect(lines(tree)).toEqual(['{"summary":"Thinking…"}', "  ⎿  ", patch]);
	});

	test("a structured return arrives as yaml, so it draws as a code block", async ($, on) => {
		beneath(on);

		const tree = await $.ui.render(row({}));

		expect(prose(tree)).toEqual([]);
		expect(blocks(tree)[1]).toEqual({ source: result, language: "yaml" });
	});

	test("a json result draws as a code block too", async ($, on) => {
		beneath(on);

		const text = '{\n  "modules": [\n    "sandbox"\n  ]\n}';
		const part = { type: "text", text, _meta: { "codemode/encoding": "text" } };
		const tree = await $.ui.render(row({ output: [part] }));

		expect(prose(tree)).toEqual([]);
		expect(blocks(tree)[1]).toEqual({ source: text, language: "json" });
	});
});

/*
 * The model says whether a module is worth reading; the person reading it may disagree. The
 * control is how they say so, per row, without the model having said anything.
 */
