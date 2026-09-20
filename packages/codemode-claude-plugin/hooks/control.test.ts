import { describe, expect, test } from "claude-code/testing";

import { pending } from "./summarise.ts";
import { beneath, blocks, controls, lines, module, order, result, row } from "./testing.ts";

/*
 * The row draws the module highlighted and its result as the parts it is made of. Raw is the
 * other thing the person may want: what the model actually sent and actually read back.
 */
describe("the raw control", () => {
	test("every row carries a control naming what a press will show", async ($, on) => {
		beneath(on);

		const drawn = await $.ui.render(row({ tool_use_id: "control-1" }));

		expect(controls(drawn).map((control) => control.label)).toEqual(["show raw"]);
	});

	test("a press swaps the module and the result for the raw text", async ($, on) => {
		beneath(on);
		on("model.complete", () => ({ value: "Reading a file" }));

		const first = await $.ui.render(row({ tool_use_id: "swap-1" }));

		expect(blocks(first)).toEqual([
			{ source: module, language: "typescript", startLine: 1 },
			{ source: result, language: "yaml" },
		]);

		await pending();
		await $.ui.press({ plugin: "codemode", key: "codemode:raw:swap-1" });
		const raw = await $.ui.render(row({ tool_use_id: "swap-1" }));

		/*
		 * Nothing highlighted, and the header is the one the row wrote either way — the escaped
		 * argument it replaced is what a press is for getting away from, not back to.
		 */
		expect(blocks(raw)).toEqual([]);
		expect(lines(raw)).toEqual(["code · Reading a file", module, "  ⎿  ", result]);
		expect(controls(raw).map((control) => control.label)).toEqual(["show module"]);
	});

	/* A press reads the row as it was last drawn, so the way back runs through a draw. */
	test("a second press puts the module back", async ($, on) => {
		beneath(on);

		await $.ui.render(row({ tool_use_id: "swap-2" }));
		await $.ui.press({ plugin: "codemode", key: "codemode:raw:swap-2" });
		await $.ui.render(row({ tool_use_id: "swap-2" }));
		await $.ui.press({ plugin: "codemode", key: "codemode:raw:swap-2" });

		const again = await $.ui.render(row({ tool_use_id: "swap-2" }));

		expect(blocks(again).length).toBe(2);
	});

});

/*
 * The control sits at the foot of the row, under everything the row drew: the engine is handed
 * the header alone either way, so what comes between them is the module and what it answered.
 */
describe("where the control sits", () => {
	test("comes last, under the module and the result", async ($, on) => {
		beneath(on);

		const drawn = await $.ui.render(row({ tool_use_id: "place-2" }));

		expect(order(drawn)).toEqual(["Box", "Text", "Box", "Code", "Box", "Text", "Box", "Code", "Button"]);
	});

	test("the engine is handed no output in either mode", async ($, on) => {
		const handed: unknown[] = [];

		on("ui.render", ($$, e) => {
			handed.push((e.props as { output?: unknown }).output);

			return { type: "Text", children: ["row"] };
		});

		await $.ui.render(row({ tool_use_id: "place-1" }));
		await $.ui.press({ plugin: "codemode", key: "codemode:raw:place-1" });
		await $.ui.render(row({ tool_use_id: "place-1" }));

		expect(handed).toEqual([undefined, undefined]);
	});
});
