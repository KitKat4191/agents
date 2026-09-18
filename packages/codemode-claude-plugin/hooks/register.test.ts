import type { On } from "claude-code";
import { describe, expect, test } from "claude-code/testing";

const tool = "mcp__plugin_codemode_codemode__code";

const module = `import { readFile } from "state";

export default async function () {
	return readFile({ path: "/a.ts" });
}`;

const result = "modules:\n  - sandbox\n  - state\ncount: 2\n";

function contentPart(text: string, meta: Record<string, string>) {
	return { type: "text", text, _meta: meta };
}

function row(props: Record<string, unknown>) {
	return {
		surface: "terminal" as const,
		component: "ToolUse" as const,
		requestId: "call-1",
		props: {
			tool_use_id: "call-1",
			tool,
			input: { code: module, showCode: true },
			output: [{ type: "text", text: result, _meta: { "codemode/encoding": "yaml" } }],
			isRunning: false,
			isErrored: false,
			isInterrupted: false,
			...props,
		},
	};
}

/* The text of a drawn tree, line by line, however the elements nest. */
function lines(tree: unknown): string[] {
	if (typeof tree === "string") return [tree];
	if (Array.isArray(tree)) return tree.flatMap((child) => lines(child));

	const { children } = (tree ?? {}) as { children?: unknown };

	return children === undefined ? [] : lines(children);
}

/* The props of every element of one kind in a drawn tree, in the order they are drawn. */
function elementsOf(tree: unknown, kind: string): Record<string, unknown>[] {
	if (typeof tree === "string") return [];
	if (Array.isArray(tree)) return tree.flatMap((child) => elementsOf(child, kind));

	const { type, props, children } = (tree ?? {}) as {
		type?: unknown;
		props?: Record<string, unknown>;
		children?: unknown;
	};

	if (type === kind && props) return [props];

	return children === undefined ? [] : elementsOf(children, kind);
}

function blocks(tree: unknown): Record<string, unknown>[] {
	return elementsOf(tree, "Code");
}

function prose(tree: unknown): Record<string, unknown>[] {
	return elementsOf(tree, "Markdown");
}

/* The engine's own row, so a test can tell where the hook put it. */
function beneath(on: On) {
	on("ui.render", ($, e) => ({
		type: "Text",
		children: [JSON.stringify((e.props as { input: unknown; output?: unknown }).input)],
	}));
}

describe("register", () => {
	test("the engine's row comes first, then the module, then the result", async ($, on) => {
		beneath(on);

		const drawn = await $.ui.render(row({}));

		expect(lines(drawn)).toEqual(['{"lines":5}', "  ⎿  "]);
		expect(blocks(drawn)).toEqual([
			{ source: module, language: "typescript", startLine: 1, wrap: "truncate-end" },
			{ source: result, language: "yaml", wrap: "truncate-end" },
		]);
	});

	test("the header carries the summary alone, not the arguments under it", async ($, on) => {
		beneath(on);

		const input = { code: module, showCode: true, summary: "reads a file", arguments: { path: "/x" } };
		const tree = await $.ui.render(row({ input }));

		expect(lines(tree)).toEqual(['{"summary":"reads a file"}', "  ⎿  "]);
	});

	test("a call that gave a summary is headed by it, not by a line count", async ($, on) => {
		beneath(on);

		const input = { code: module, showCode: true, summary: "reads the hostname" };
		const tree = await $.ui.render(row({ input }));

		expect(lines(tree)).toEqual(['{"summary":"reads the hostname"}', "  ⎿  "]);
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
		const drawn = await $.ui.render(row({ input: { code: long.join("\n"), showCode: true } }));

		expect(blocks(drawn)[0]?.source).toBe(long.join("\n"));
		expect(lines(drawn)).toEqual(['{"lines":200}', "  ⎿  "]);
	});

	test("a call still running draws the module with no result block", async ($, on) => {
		beneath(on);

		const drawn = await $.ui.render(row({ isRunning: true, output: undefined }));

		expect(blocks(drawn)).toEqual([{ source: module, language: "typescript", startLine: 1, wrap: "truncate-end" }]);
		expect(lines(drawn)).toEqual(['{"lines":5}']);
	});

	/*
	 * A failed call carries no `output`: Claude Code draws the error under the header itself, from
	 * state no hook can see, and nothing suppresses it. So the row draws the module and stops.
	 */
	test("an errored call draws the module and no result block of its own", async ($, on) => {
		beneath(on);

		const tree = await $.ui.render(row({ isErrored: true, output: undefined }));

		expect(blocks(tree)).toEqual([
			{ source: module, language: "typescript", startLine: 1, wrap: "truncate-end" },
		]);
		expect(prose(tree)).toEqual([]);
	});

	test("a call that did not ask to be shown is left to the engine", async ($, on) => {
		on("ui.render", () => ({ type: "Text", children: ["drawn beneath"] }));

		const omitted = await $.ui.render(row({ input: { code: module } }));
		const refused = await $.ui.render(row({ input: { code: module, showCode: false } }));

		expect(lines(omitted)).toEqual(["drawn beneath"]);
		expect(lines(refused)).toEqual(["drawn beneath"]);
		expect(blocks(omitted)).toEqual([]);
		expect(blocks(refused)).toEqual([]);
	});

	test("a row whose input carries no code is left to the engine", async ($, on) => {
		on("ui.render", () => ({ type: "Text", children: ["drawn beneath"] }));

		const drawn = await $.ui.render(row({ input: { other: "thing", showCode: true } }));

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
			wrap: "truncate-end",
		});
		expect(lines(tree)).toEqual(['{"lines":5}', "  ⎿  ", "before"]);
	});

	test("a tagged diff draws through the engine's diff renderer", async ($, on) => {
		beneath(on);

		const patch = "@@ -1 +1 @@\n-const a = 1;\n+const a = 2;";
		const tree = await $.ui.render(row({ output: [contentPart(patch, { "codemode/encoding": "diff" })] }));

		expect(blocks(tree)[1]).toEqual({ source: patch, format: "diff", wrap: "truncate-end" });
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
	test("a returned string draws as markdown even when it reads as yaml", async ($, on) => {
		beneath(on);

		const text = "name: my-app\nversion: 1.0.0\n";
		const part = { type: "text", text, _meta: { "codemode/encoding": "text" } };
		const tree = await $.ui.render(row({ output: [part] }));

		expect(prose(tree)).toEqual([{ text }]);
		expect(blocks(tree)).toEqual([{ source: module, language: "typescript", startLine: 1, wrap: "truncate-end" }]);
	});

	test("a structured return arrives as yaml, so it draws as a code block", async ($, on) => {
		beneath(on);

		const tree = await $.ui.render(row({}));

		expect(prose(tree)).toEqual([]);
		expect(blocks(tree)[1]).toEqual({ source: result, language: "yaml", wrap: "truncate-end" });
	});

	test("a json result draws as a code block too", async ($, on) => {
		beneath(on);

		const text = '{\n  "modules": [\n    "sandbox"\n  ]\n}';
		const part = { type: "text", text, _meta: { "codemode/encoding": "text" } };
		const tree = await $.ui.render(row({ output: [part] }));

		expect(prose(tree)).toEqual([]);
		expect(blocks(tree)[1]).toEqual({ source: text, language: "json", wrap: "truncate-end" });
	});
});
