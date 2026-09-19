import type { ToolGroupCall } from "claude-code";
import { describe, expect, test } from "claude-code/testing";

import { pending } from "./summarise.ts";
import { lines, tool } from "./testing.ts";

function group(calls: ToolGroupCall[], isExpanded = false) {
	return {
		surface: "terminal" as const,
		component: "ToolGroup" as const,
		requestId: "group-1",
		props: { calls, isActive: false, isExpanded },
	};
}

function call(id: string, input: unknown): ToolGroupCall {
	return { tool_use_id: id, tool, input, isRunning: false, isErrored: false, isInterrupted: false };
}

/*
 * Collapsed, the engine draws one line naming the server and a count, and `ToolUse` never fires —
 * so without this the phrase naming each call would never be seen at all.
 */
describe("the collapsed group", () => {
	test("lists each call's phrase under the engine's own line", async ($, on) => {
		on("ui.render", () => ({ type: "Text", children: ["the group's line"] }));
		on("model.complete", ($$, e) => ({
			value: String((e as { prompt?: unknown }).prompt ?? "").includes("a = 1")
				? "Reading a file"
				: "Counting the tests",
		}));

		const calls = [
			call("group-one", { code: "export const a = 1;" }),
			call("group-two", { code: "export const b = 2;" }),
		];

		await $.ui.render(group(calls));
		await pending();

		const drawn = await $.ui.render(group(calls));

		/* The engine's own line is a placeholder the hook returns, not text of its own. */
		expect(lines(drawn)).toEqual(["  ⎿  Reading a file", "  ⎿  Counting the tests"]);
	});

	test("leaves an expanded group to the engine, which draws each row instead", async ($, on) => {
		on("ui.render", () => ({ type: "Text", children: ["the group's line"] }));
		on("model.complete", () => ({ value: "Reading a file" }));

		const drawn = await $.ui.render(group([call("group-three", { code: "export const c = 3;" })], true));

		expect(lines(drawn)).toEqual(["the group's line"]);
	});

	test("says nothing under a group whose calls carry no module", async ($, on) => {
		on("ui.render", () => ({ type: "Text", children: ["the group's line"] }));

		const drawn = await $.ui.render(group([call("group-four", { other: "thing" })]));

		expect(lines(drawn)).toEqual(["the group's line"]);
	});

	/*
	 * The engine's ToolGroup matcher takes no tool, so this hook sees every group in the session.
	 * Another tool's is not ours to draw, and not ours to spend a completion on.
	 */
	test("leaves a group of another tool's calls alone, and asks nothing", async ($, on) => {
		let asked = 0;

		on("ui.render", () => ({ type: "Text", children: ["the group's line"] }));
		on("model.complete", () => {
			asked += 1;

			return { value: "Reading a file" };
		});

		const elsewhere = {
			tool_use_id: "bash-1",
			tool: "Bash",
			input: { command: "ls", code: "export const a = 1;" },
			isRunning: false,
			isErrored: false,
			isInterrupted: false,
		};

		const drawn = await $.ui.render(group([elsewhere]));
		await pending();

		expect(lines(drawn)).toEqual(["the group's line"]);
		expect(asked).toBe(0);
	});
});
