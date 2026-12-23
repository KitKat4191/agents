import { expect, test } from "claude-code/testing";
import type { EngineCall } from "claude-code/testing";

import { isAcceptKey, isDraftSent, isTextChange, isWorthSuggesting } from "./register.tsx";
import { parseEntities } from "./schema.ts";
import { continueWith, findsSomethingNew, markup, partialMarkup, recall, remember } from "./stages.ts";

test("only a draft long enough to rewrite, and not a slash command, gets a suggestion", () => {
	const cases = [
		["make it so retries never charge the card twice", true],
		["can you fix it", true],
		["yes, do it", false],
		["   yes, do it      ", false],
		["/prompt-suggestions something long enough", false],
		["  /review this whole branch please", false],
	] as const;

	for (const [draft, expected] of cases) {
		expect(isWorthSuggesting(draft)).toBe(expected);
	}
});

test("stage 1's reply is read only when every entity is exactly one kind", () => {
	const cases = [
		[
			'```json\n[{"phrases": ["it", "the cache"], "refersTo": "Redis"}, {"phrases": ["cooper netties"], "meant": "Kubernetes"}]\n```',
			[
				{ phrases: ["it", "the cache"], refersTo: "Redis" },
				{ phrases: ["cooper netties"], meant: "Kubernetes" },
			],
		],
		["[]", []],
		['[{"phrases": ["that one"], "refersTo": "the PR", "isAmbiguous": true}]', undefined],
		['[{"phrases": "it", "refersTo": "Redis"}]', undefined],
		['[{"phrases": ["it"], "isAmbiguous": false}]', undefined],
		['[{"phrases": ["it"]}]', undefined],
		['[{"phrases": ["it"], "refersTo": "Redis", "size": "2 GB"}]', undefined],
		['{"references": [], "ambiguities": [], "identifiers": [], "corrections": []}', undefined],
		["Entities: none", undefined],
	] as const;

	for (const [reply, expected] of cases) {
		expect(parseEntities(reply)).toEqual(expected);
	}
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

test("a rewrite still streaming borrows the rest of the earlier suggestion, from the next word on", () => {
	expect(continueWith("Fix the flaky", "Fix the flaky test in CI.")).toBe("Fix the flaky test in CI.");
	expect(continueWith("Fix the fla", "Fix the flaky test in CI.")).toBe("Fix the fla test in CI.");
	expect(continueWith("Fix the flaky test in CI, please.", "Fix the flaky test.")).toBe("Fix the flaky test in CI, please.");
	expect(continueWith("Fix", null)).toBe("Fix");
});

test("a refreshed extraction counts as new only when it covers a phrase the used one didn't", () => {
	const correction = { phrases: ["get hub"], meant: "GitHub" };
	const used = [{ phrases: ["it"], refersTo: "the deploy script" }, correction];
	const reworded = [
		{ phrases: ["it"], refersTo: "deploy.sh, the script" },
		correction,
	];
	const asksMore = [...used, { phrases: ["the bucket"], isAmbiguous: true as const }];
	const correctsMore = [...used, { phrases: ["pull you me"], meant: "Pulumi" }];
	const nowAmbiguous = [{ phrases: ["it"], isAmbiguous: true as const }, correction];

	expect(findsSomethingNew(used, reworded)).toBe(false);
	expect(findsSomethingNew(used, asksMore)).toBe(true);
	expect(findsSomethingNew(used, correctsMore)).toBe(true);
	expect(findsSomethingNew(used, nowAmbiguous)).toBe(true);
});

test("sending an earlier message leaves the draft being typed alone", () => {
	const cases = [
		["fix the retry logic", "fix the retry logic", true],
		["fix the retry logic ", "<context>a page</context>\nfix the retry logic", true],
		["", "fix the retry logic", true],
		["now rename the module", "fix the retry logic", false],
	] as const;

	for (const [box, sent, expected] of cases) {
		expect(isDraftSent(box, sent)).toBe(expected);
	}
});

test("a message queued mid-turn takes its suggestion with it, and going out later spares the next one", async ($, on) => {
	const shown = { isComplete: true, isStale: false, id: "1", typed: "fix teh retries", rewrite: "Fix the retries." };
	let stored: unknown = shown;
	on("state.get", () => ({ value: { value: stored, version: 1 } }));
	on("state.set", (_, e) => {
		stored = e.value;

		return { value: { isSet: true, version: 2 } };
	});
	on("process.hookEnv", () => ({ value: {} }));
	on("prompt.read", () => ({ value: { text: "now rename the module", cursor: 21 } }));
	on("prompt.change", (_, e) => ({ text: e.text }));
	on("prompt.submit", (_, e) => ({ text: e.text }));

	const prompt = $.prompt as typeof $.prompt & { change: EngineCall<"prompt.change"> };
	await prompt.change({ text: "", cursor: 0, origin: { kind: "clear" } });
	expect(stored).toBe(null);

	stored = shown;
	await $.prompt.submit({ text: "fix teh retries", wait: false, origin: { kind: "composer" } });
	expect(stored).toEqual(shown);
});
