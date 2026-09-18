import { describe, expect, test } from "claude-code/testing";

const tool = "mcp__codemode__code";

const module = `import { readFile } from "state";

export default async function () {
	return readFile({ path: "/a.ts" });
}`;

function row(props: Record<string, unknown>) {
	return {
		surface: "terminal" as const,
		component: "ToolUse" as const,
		requestId: "call-1",
		props: {
			tool_use_id: "call-1",
			tool,
			input: { code: module },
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

describe("register", () => {
	test("the module is drawn line by line, under a heading that counts them", async ($) => {
		const drawn = await $.ui.render(row({}));

		expect(lines(drawn)).toEqual([
			"code · 5 lines · ran",
			'  import { readFile } from "state";',
			"  ",
			"  export default async function () {",
			'  	return readFile({ path: "/a.ts" });',
			"  }",
		]);
	});

	test("a call still running says so, and a failed one says that", async ($) => {
		const running = await $.ui.render(row({ isRunning: true }));
		const failed = await $.ui.render(row({ isErrored: true }));

		expect(lines(running)[0]).toBe("code · 5 lines · running");
		expect(lines(failed)[0]).toBe("code · 5 lines · failed");
	});

	test("a long module is cut, and says how much it cut", async ($) => {
		const long = Array.from({ length: 20 }, (entry, index) => `const line${index} = ${index};`);
		const drawn = await $.ui.render(row({ input: { code: long.join("\n") } }));
		const drawnLines = lines(drawn);

		expect(drawnLines[0]).toBe("code · 20 lines · ran");
		expect(drawnLines.at(-1)).toBe("  … 8 more");
		expect(drawnLines.length).toBe(14);
	});

	test("a row whose input carries no code is left to the engine", async ($, on) => {
		on("ui.render", () => ({ type: "Text", children: ["drawn beneath"] }));

		const drawn = await $.ui.render(row({ input: { other: "thing" } }));

		expect(lines(drawn)).toEqual(["drawn beneath"]);
	});
});
