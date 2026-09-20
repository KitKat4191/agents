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

		expect(lines(first)[0]).toBe("code · Thinking…");
		expect(asked.length).toBe(1);

		/* The request the row deliberately did not wait on. */
		await pending();

		const second = await $.ui.render(row({ tool_use_id: "named-1" }));

		expect(lines(second)[0]).toBe("code · Reading a file");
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
		let handed: unknown = "unset";

		on("model.complete", () => ({ value: "Reading a file" }));
		on("ui.render", ($$, e) => {
			handed = (e.props as { input: unknown }).input;

			return { type: "Text", children: [String((e.props as { tool: unknown }).tool)] };
		});

		const input = { code: "export const a = 1;", arguments: { path: "/x" } };

		await $.ui.render(row({ tool_use_id: "named-3", input }));
		await pending();

		const drawn = await $.ui.render(row({ tool_use_id: "named-3", input }));

		expect(lines(drawn)[0]).toBe("code · Reading a file");
		/* Nothing is drawn after the line: the arguments the engine would spell out are gone. */
		expect(handed).toEqual({});
	});

	test("says how many lines it ran when the model says nothing useful", async ($, on) => {
		beneath(on);

		on("model.complete", () => ({ value: "   " }));

		await $.ui.render(row({ tool_use_id: "named-4" }));
		await pending();

		const drawn = await $.ui.render(row({ tool_use_id: "named-4" }));

		expect(lines(drawn)[0]).toBe("code · 5 lines");
	});

	/*
	 * What the call was and what it cost, as one label of parts a reader can take in at a
	 * glance — the engine puts the tool's own name in front of it.
	 */
	test("the header says the phrase, the time and the tokens as one label", async ($, on) => {
		beneath(on);

		on("model.complete", () => ({ value: "Reading a file" }));

		const output = [
			{
				type: "text",
				text: "x".repeat(8000),
				_meta: {
					"codemode/encoding": "text",
					"codemode/timing": JSON.stringify({ total: 2 }),
				},
			},
		];

		await $.ui.render(row({ tool_use_id: "costed-1", output }));
		await pending();

		const drawn = await $.ui.render(row({ tool_use_id: "costed-1", output }));

		expect(lines(drawn)[0]).toBe("code · Reading a file · 2ms · 2k tokens");
	});
});
