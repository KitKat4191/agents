import { expect, test } from "claude-code/testing";

import { isWorthRewriting } from "./register.tsx";
import { EXTRACTED, parse } from "./schema.ts";
import { diffDecorations, markup, settle, wordDiff } from "./stages.ts";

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

test("stage 1's reply is read only when it matches the extract schema whole", () => {
	const none = { references: [], ambiguities: [], identifiers: [], corrections: [] };
	const cases = [
		[
			'```json\n{"references": [{"phrase": "it", "refersTo": "the cache"}], "ambiguities": [], "identifiers": ["Redis"], "corrections": []}\n```',
			{ ...none, references: [{ phrase: "it", refersTo: "the cache" }], identifiers: ["Redis"] },
		],
		['{"references": [], "ambiguities": [], "identifiers": []}', undefined],
		['{"references": [], "ambiguities": [], "identifiers": [], "corrections": [{"meant": "find"}]}', undefined],
		['{"references": [], "ambiguities": [{"phrase": "it", "readings": ["only one"]}], "identifiers": [], "corrections": []}', undefined],
		['{"references": [], "ambiguities": [{"phrase": "it", "readings": ["a", "b", "c", "d", "e"]}], "identifiers": [], "corrections": []}', undefined],
		['{"references": [{"phrase": "it", "refersTo": "x", "isAuthorsChoice": false}], "ambiguities": [], "identifiers": [], "corrections": []}', undefined],
		['{"references": [], "ambiguities": [], "identifiers": [], "corrections": [], "summary": "x"}', undefined],
		["References: none", undefined],
	] as const;

	for (const [reply, expected] of cases) {
		expect(parse(EXTRACTED, reply)).toEqual(expected);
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

test("a word diff marks what the rewrite removed and added, at offsets into the rewrite", () => {
	const runs = wordDiff("please fix the bugg now", "fix the bug now");

	expect(runs).toEqual([
		{ kind: "removed", text: "please " },
		{ kind: "same", text: "fix the " },
		{ kind: "removed", text: "bugg" },
		{ kind: "added", text: "bug" },
		{ kind: "same", text: " now" },
	]);
	expect(diffDecorations(runs)).toEqual([
		{ start: 0, end: 0, virtualText: "please ", color: "diffRemovedWord", strikethrough: true },
		{ start: 8, end: 8, virtualText: "bugg", color: "diffRemovedWord", strikethrough: true },
		{ start: 8, end: 11, color: "diffAddedWord" },
	]);
});

test("markup groups an edit into whole phrases, absorbing a match no longer than the edits around it", () => {
	expect(markup("please fix the bugg now", "fix the bug now")).toEqual([
		{ gap: "", kind: "changed", removed: "please", added: "" },
		{ gap: " ", kind: "same", text: "fix the" },
		{ gap: " ", kind: "changed", removed: "bugg", added: "bug" },
		{ gap: " ", kind: "same", text: "now" },
	]);
	expect(markup("the cat sat on the mat today", "a dog sat by a rug today")).toEqual([
		{ gap: "", kind: "changed", removed: "the cat sat on the mat", added: "a dog sat by a rug" },
		{ gap: " ", kind: "same", text: "today" },
	]);
	expect(markup("https://example.com/a.png\nit's too long right", "https://example.com/a.png\nIt's too long.")).toEqual([
		{ gap: "", kind: "same", text: "https://example.com/a.png\n" },
		{ gap: "", kind: "changed", removed: "it's", added: "It's" },
		{ gap: " ", kind: "same", text: "too long" },
		{ gap: " ", kind: "changed", removed: "right", added: "." },
	]);
});
