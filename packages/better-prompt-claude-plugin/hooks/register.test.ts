import { expect, test } from "claude-code/testing";

import { isAcceptKey, isTextChange, isWorthSuggesting } from "./register.tsx";
import { EXTRACTED, parse } from "./schema.ts";
import { applyPicks, continueWith, findsSomethingNew, markup, partialMarkup, recall, remember, settle } from "./stages.ts";

test("only a draft long enough to rewrite, and not a slash command, gets a suggestion", () => {
	const cases = [
		["make it so retries never charge the card twice", true],
		["can you fix it", true],
		["yes, do it", false],
		["   yes, do it      ", false],
		["/better-prompt something long enough", false],
		["  /review this whole branch please", false],
	] as const;

	for (const [draft, expected] of cases) {
		expect(isWorthSuggesting(draft)).toBe(expected);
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

test("Tab, or the up or right arrow at the end of the draft, takes the suggestion", () => {
	const draft = { text: "fix the flaky test", cursor: 18 };
	const cases = [
		[{ ...draft, key: { key: "tab" } }, true],
		[{ ...draft, key: { key: "right" } }, true],
		[{ ...draft, key: { key: "up" } }, true],
		[{ ...draft, cursor: 4, key: { key: "up" } }, false],
		[{ ...draft, key: { key: "up", shift: true } }, false],
		[{ ...draft, cursor: 4, key: { key: "right" } }, false],
		[{ ...draft, key: { key: "right", shift: true } }, false],
		[{ ...draft, key: { key: "tab", ctrl: true } }, false],
		[{ ...draft, key: { key: "left" } }, false],
		[draft, false],
	] as const;

	for (const [edit, expected] of cases) {
		expect(isAcceptKey(edit)).toBe(expected);
	}
});

test("a click or arrow that only moves the cursor is not a change to the draft", () => {
	const cases = [
		[{ start: 4, end: 4, inputText: "" }, false],
		[{ start: 4, end: 4, inputText: "x" }, true],
		[{ start: 3, end: 4, inputText: "" }, true],
		[{ start: 0, end: 9, inputText: "pasted" }, true],
	] as const;

	for (const [edit, expected] of cases) {
		expect(isTextChange(edit)).toBe(expected);
	}
});

test("the rewrite cache drops the least recently used draft first", () => {
	const cache = new Map<string, string>();
	remember(cache, "first", "1", 2);
	remember(cache, "second", "2", 2);
	expect(recall(cache, "first")).toBe("1");
	remember(cache, "third", "3", 2);

	expect([...cache.keys()]).toEqual(["first", "third"]);
	expect(recall(cache, "second")).toBe(undefined);
});

test("a rewrite still being written strikes nothing it hasn't reached yet", () => {
	expect(partialMarkup("please fix the bugg now", "fix the bu")).toEqual([
		{ gap: "", kind: "changed", removed: "please", added: "" },
		{ gap: " ", kind: "same", text: "fix the" },
		{ gap: " ", kind: "changed", removed: "", added: "bu" },
	]);
	expect(partialMarkup("please fix the bugg now", "fix the")).toEqual([
		{ gap: "", kind: "changed", removed: "please", added: "" },
		{ gap: " ", kind: "same", text: "fix the" },
	]);
});

test("a refreshed extraction keeps the readings already picked, and leaves skipped ones open", () => {
	const picked = { phrase: "the bucket", readings: ["logs bucket", "backups bucket"] };
	const skipped = { phrase: "that one", readings: ["the PR", "the issue"] };
	const refreshed = { references: [], ambiguities: [picked, skipped], identifiers: [], corrections: [] };

	expect(applyPicks(refreshed, new Map([["the bucket", "logs bucket"], ["that one", null]]))).toEqual({
		references: [{ phrase: "the bucket", refersTo: "logs bucket", isAuthorsChoice: true }],
		ambiguities: [skipped],
		identifiers: [],
		corrections: [],
	});
});

test("a rewrite still streaming borrows the rest of the earlier suggestion, from the next word on", () => {
	expect(continueWith("Fix the flaky", "Fix the flaky test in CI.")).toBe("Fix the flaky test in CI.");
	expect(continueWith("Fix the fla", "Fix the flaky test in CI.")).toBe("Fix the fla test in CI.");
	expect(continueWith("Fix the flaky test in CI, please.", "Fix the flaky test.")).toBe("Fix the flaky test in CI, please.");
	expect(continueWith("Fix", null)).toBe("Fix");
});

test("a refreshed extraction counts as new only when it covers a phrase the used one didn't", () => {
	const used = {
		references: [{ phrase: "it", refersTo: "the deploy script" }],
		ambiguities: [],
		identifiers: ["deploy.sh"],
		corrections: [{ typed: "get hub", meant: "GitHub" }],
	};
	const reworded = {
		...used,
		references: [{ phrase: "it", refersTo: "deploy.sh, the script" }],
		identifiers: ["deploy.sh", "main"],
	};
	const asksMore = { ...used, ambiguities: [{ phrase: "the bucket", readings: ["logs", "backups"] }] };
	const correctsMore = { ...used, corrections: [...used.corrections, { typed: "pull you me", meant: "Pulumi" }] };

	expect(findsSomethingNew(used, reworded)).toBe(false);
	expect(findsSomethingNew(used, asksMore)).toBe(true);
	expect(findsSomethingNew(used, correctsMore)).toBe(true);
});
