import { expect, test } from "claude-code/testing";

import { ambiguitiesIn, isWorthRewriting, settle } from "./register.tsx";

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

test("a marked ambiguity becomes a question, and the pick settles only its line", () => {
	const references = [
		"- References:",
		'  - "the bucket" → the `global` stack\'s static bucket',
		"  - ambiguous: \"it\" → the mod's prompts | the mod's code",
		'  - ambiguous: "that" → only one reading',
		"- Identifiers: none",
	].join("\n");

	const found = ambiguitiesIn(references);
	expect(found.map(({ phrase, readings }) => ({ phrase, readings }))).toEqual([
		{ phrase: "it", readings: ["the mod's prompts", "the mod's code"] },
	]);

	expect(settle(references, found[0]!, "the mod's code")).toBe(
		[
			"- References:",
			'  - "the bucket" → the `global` stack\'s static bucket',
			"- \"it\" → the mod's code (the author's choice)",
			'  - ambiguous: "that" → only one reading',
			"- Identifiers: none",
		].join("\n"),
	);
});
