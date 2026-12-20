import { expect, test } from "claude-code/testing";

import { isWorthRewriting } from "./register.tsx";
import { parseExtracted, settle } from "./stages.ts";

const typed = {
	text: "make it so retries never charge the card twice",
	wait: false,
	origin: { kind: "composer" },
} as const;

test("only prompts the person typed are rewritten", () => {
	const cases = [
		[typed, true],
		[{ ...typed, origin: { kind: "bridge" } }, true],
		[{ ...typed, origin: { kind: "peer" } }, false],
		[{ ...typed, origin: { kind: "task-notification" } }, false],
		[{ ...typed, isMeta: true }, false],
		[{ ...typed, text: "yes, do it" }, false],
		[{ ...typed, text: "can you fix it" }, true],
	] as const;

	for (const [input, expected] of cases) {
		expect(isWorthRewriting(input)).toBe(expected);
	}
});

test("stage 1's reply is read as JSON, keeping what is well formed", () => {
	const none = { references: [], ambiguities: [], identifiers: [], corrections: [] };
	const cases = [
		[
			'```json\n{"references": [{"phrase": "it", "refersTo": "the cache"}], "identifiers": ["Redis"]}\n```',
			{ ...none, references: [{ phrase: "it", refersTo: "the cache" }], identifiers: ["Redis"] },
		],
		[
			'{"ambiguities": [{"phrase": "that", "readings": ["a", "b", "c", "d", "e"]}, {"phrase": "it", "readings": ["only one"]}]}',
			{ ...none, ambiguities: [{ phrase: "that", readings: ["a", "b", "c", "d"] }] },
		],
		['{"corrections": [{"meant": "find", "typed": "fight"}, {"meant": "find"}]}', { ...none, corrections: [{ meant: "find", typed: "fight" }] }],
		['{"references": "none"}', undefined],
		["References: none", undefined],
		['{"references": [', undefined],
	] as const;

	for (const [reply, expected] of cases) {
		expect(parseExtracted(reply)).toEqual(expected);
	}
});

test("a picked reading settles its own ambiguity as the author's choice", () => {
	const first = { phrase: "it", readings: ["the prompts", "the code"] };
	const second = { phrase: "that", readings: ["the old one", "the new one"] };
	const extracted = { references: [], ambiguities: [first, second], identifiers: [], corrections: [] };

	expect(settle(extracted, first, "the code")).toEqual({
		references: [{ phrase: "it", refersTo: "the code", isAuthorsChoice: true }],
		ambiguities: [second],
		identifiers: [],
		corrections: [],
	});
});
