import { describe, expect, test } from "claude-code/testing";

import { pending } from "./summarise.ts";
import { beneath, blocks, controls, lines, module, order, result, row, tool } from "./testing.ts";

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

	test("a press hands the row back to the engine, drawn as its own", async ($, on) => {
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

		/* Nothing of the row's own is left: the engine's row, and the control under it. */
		expect(blocks(raw)).toEqual([]);
		expect(lines(raw)).toEqual([tool]);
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
 * The control sits at the foot of the row, under everything above it: the module and what it
 * answered when the row draws them, and the engine's own row when a press hands it back.
 */
describe("where the control sits", () => {
	test("comes last, under the module and the result", async ($, on) => {
		beneath(on);

		const drawn = await $.ui.render(row({ tool_use_id: "place-2" }));

		expect(order(drawn)).toEqual(["Box", "Text", "Box", "Code", "Box", "Text", "Box", "Code", "Button"]);
	});

	/* Withholding the output is what lets the row put its own above it; raw puts nothing. */
	test("the engine is handed no output only while the row draws its own", async ($, on) => {
		const handed: unknown[] = [];

		on("ui.render", ($$, e) => {
			handed.push((e.props as { output?: unknown }).output);

			return { type: "Text", children: ["row"] };
		});

		const drawn = row({ tool_use_id: "place-1" });

		await $.ui.render(drawn);
		await $.ui.press({ plugin: "codemode", key: "codemode:raw:place-1" });
		await $.ui.render(drawn);

		expect(handed).toEqual([undefined, drawn.props.output]);
	});
});
