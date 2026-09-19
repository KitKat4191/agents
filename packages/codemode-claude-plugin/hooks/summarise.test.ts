import { describe, expect, test } from "claude-code/testing";

import { pending } from "./summarise.ts";
import { beneath, lines, row } from "./testing.ts";

/*
 * The tool asks for no summary: a call spends nothing naming itself, and the row is labelled
 * afterwards by a cheap model reading the module it ran.
 */
describe("naming a row", () => {
	test("draws the line count first and the phrase once it answers, asking once", async ($, on) => {
		beneath(on);

		const asked: string[] = [];

		on("model.complete", ($$, e) => {
			asked.push(String((e as { prompt?: unknown }).prompt ?? ""));

			return { value: "Reading a file" };
		});

		const first = await $.ui.render(row({ tool_use_id: "named-1" }));

		expect(lines(first)[0]).toBe('{"summary":"Thinking…"}');
		expect(asked.length).toBe(1);

		/* The request the row deliberately did not wait on. */
		await pending();

		const second = await $.ui.render(row({ tool_use_id: "named-1" }));

		expect(lines(second)[0]).toBe('{"summary":"Reading a file"}');
		expect(asked.length).toBe(1);
	});

	test("asks with the module, not with the whole call", async ($, on) => {
		beneath(on);

		const asked: string[] = [];

		on("model.complete", ($$, e) => {
			asked.push(String((e as { prompt?: unknown }).prompt ?? ""));

			return { value: "Reading a file" };
		});

		await $.ui.render(row({ tool_use_id: "named-2", input: { code: "export const a = 1;" } }));
		await pending();

		expect(asked).toEqual(["export const a = 1;"]);
	});

	/* A phrase stands where the escaped arguments would be, and nothing else comes with it. */
	test("the header carries the phrase alone, not the arguments under it", async ($, on) => {
		beneath(on);

		on("model.complete", () => ({ value: "Reading a file" }));

		const input = { code: "export const a = 1;", arguments: { path: "/x" } };

		await $.ui.render(row({ tool_use_id: "named-3", input }));
		await pending();

		const drawn = await $.ui.render(row({ tool_use_id: "named-3", input }));

		expect(lines(drawn)[0]).toBe('{"summary":"Reading a file"}');
	});

	test("keeps its line count when the model says nothing useful", async ($, on) => {
		beneath(on);

		on("model.complete", () => ({ value: "   " }));

		await $.ui.render(row({ tool_use_id: "named-4" }));
		await pending();

		const drawn = await $.ui.render(row({ tool_use_id: "named-4" }));

		expect(lines(drawn)[0]).toBe('{"lines":5}');
	});
});
