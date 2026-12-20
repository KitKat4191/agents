import type { Ambiguity, Extracted } from "../types";
import { EXTRACT } from "./prompts.ts";

export const NOTHING_EXTRACTED: Extracted = { references: [], ambiguities: [], identifiers: [], corrections: [] };

export function extractPrompt(text: string): string {
	return `${EXTRACT}\n\n${JSON.stringify({ message: text })}`;
}

export function settle(extracted: Extracted, ambiguity: Ambiguity, reading: string): Extracted {
	return {
		...extracted,
		ambiguities: extracted.ambiguities.filter((other) => other !== ambiguity),
		references: [
			...extracted.references,
			{ phrase: ambiguity.phrase, refersTo: reading, isAuthorsChoice: true },
		],
	};
}

export function applyPicks(extracted: Extracted, picks: ReadonlyMap<string, string | null>): Extracted {
	return extracted.ambiguities.reduce((settled, ambiguity) => {
		const reading = picks.get(ambiguity.phrase);

		return typeof reading === "string" ? settle(settled, ambiguity, reading) : settled;
	}, extracted);
}

export function recall<V>(cache: Map<string, V>, key: string): V | undefined {
	const value = cache.get(key);
	if (value !== undefined) {
		cache.delete(key);
		cache.set(key, value);
	}

	return value;
}

export function remember<V>(cache: Map<string, V>, key: string, value: V, limit: number): void {
	cache.delete(key);
	cache.set(key, value);
	for (const oldest of cache.keys()) {
		if (cache.size <= limit) break;
		cache.delete(oldest);
	}
}

type TokenRun = { kind: "same" | "added" | "removed"; tokens: string[] };

function tokenDiff(from: string[], to: string[]): TokenRun[] {
	const common = Array.from({ length: from.length + 1 }, () => new Array<number>(to.length + 1).fill(0));
	for (let i = from.length - 1; i >= 0; i--) {
		for (let j = to.length - 1; j >= 0; j--) {
			common[i]![j] =
				from[i] === to[j] ? common[i + 1]![j + 1]! + 1 : Math.max(common[i + 1]![j]!, common[i]![j + 1]!);
		}
	}

	const runs: TokenRun[] = [];
	const push = (kind: TokenRun["kind"], token: string) => {
		const last = runs.at(-1);
		if (last?.kind === kind) last.tokens.push(token);
		else runs.push({ kind, tokens: [token] });
	};
	let i = 0;
	let j = 0;
	while (i < from.length || j < to.length) {
		if (i < from.length && j < to.length && from[i] === to[j]) {
			push("same", from[i++]!);
			j++;
		} else if (i < from.length && (j === to.length || common[i + 1]![j]! >= common[i]![j + 1]!)) {
			push("removed", from[i++]!);
		} else {
			push("added", to[j++]!);
		}
	}

	return runs;
}

export type MarkupSegment = { gap: string } & (
	| { kind: "same"; text: string }
	| { kind: "changed"; removed: string; added: string }
);

type TokenSegment = { kind: "same"; tokens: string[] } | { kind: "changed"; removed: string[]; added: string[] };

function markupTokens(text: string): string[] {
	return text
		.split(/(\n)|[^\S\n]+/)
		.filter((word): word is string => word !== undefined && word !== "")
		.flatMap((word) => {
			if (word === "\n") return [word];
			const [, opening = "", core = "", closing = ""] = /^(\(*)(.*?)([.,!?;:)"]*)$/s.exec(word) ?? [];

			return [opening, core, closing].filter((part) => part !== "");
		});
}

function gapBetween(previous: string | undefined, next: string | undefined): string {
	if (previous === undefined || next === undefined || previous === "\n" || next === "\n") return "";

	return /^[.,!?;:)]/.test(next) || previous.endsWith("(") ? "" : " ";
}

function joined(tokens: string[]): string {
	return tokens.map((token, index) => gapBetween(tokens[index - 1], token) + token).join("");
}

export function markup(before: string, after: string): MarkupSegment[] {
	const segments: TokenSegment[] = [];
	for (const run of tokenDiff(markupTokens(before), markupTokens(after))) {
		const last = segments.at(-1);
		if (run.kind === "same") segments.push({ kind: "same", tokens: run.tokens });
		else if (last?.kind === "changed") last[run.kind].push(...run.tokens);
		else segments.push({ kind: "changed", removed: run.kind === "removed" ? run.tokens : [], added: run.kind === "added" ? run.tokens : [] });
	}

	const words = (tokens: string[]) => tokens.filter((token) => /\w/.test(token)).length;
	const size = (segment: TokenSegment) =>
		segment.kind === "changed" ? Math.max(words(segment.removed), words(segment.added)) : 0;
	for (let index = 1; index < segments.length - 1; index++) {
		const [previous, current, following] = [segments[index - 1]!, segments[index]!, segments[index + 1]!];
		if (
			current.kind === "same" &&
			previous.kind === "changed" &&
			following.kind === "changed" &&
			words(current.tokens) <= Math.min(size(previous), size(following))
		) {
			segments.splice(index - 1, 3, {
				kind: "changed",
				removed: [...previous.removed, ...current.tokens, ...following.removed],
				added: [...previous.added, ...current.tokens, ...following.added],
			});
			index = Math.max(0, index - 2);
		}
	}

	const first = (segment: TokenSegment) => (segment.kind === "same" ? segment.tokens : segment.removed.length > 0 ? segment.removed : segment.added)[0];
	const last = (segment: TokenSegment) => (segment.kind === "same" ? segment.tokens : segment.added.length > 0 ? segment.added : segment.removed).at(-1);

	return segments.map((segment, index) => {
		const gap = index === 0 ? "" : gapBetween(last(segments[index - 1]!), first(segment));

		return segment.kind === "same"
			? { gap, kind: "same", text: joined(segment.tokens) }
			: { gap, kind: "changed", removed: joined(segment.removed), added: joined(segment.added) };
	});
}

export function partialMarkup(before: string, partialAfter: string): MarkupSegment[] {
	const segments = markup(before, partialAfter);
	const last = segments.at(-1);
	if (last?.kind !== "changed") return segments;
	if (last.added === "") return segments.slice(0, -1);

	return [...segments.slice(0, -1), { ...last, removed: "" }];
}

export function continueWith(partial: string, earlier: string | null): string {
	if (earlier === null || partial.length >= earlier.length) return partial;
	const boundary = earlier.slice(partial.length).search(/\s/);

	return boundary === -1 ? partial : partial + earlier.slice(partial.length + boundary);
}

export function findsSomethingNew(used: Extracted, fresh: Extracted): boolean {
	const known = new Set([
		...used.references.map((reference) => `reference:${reference.phrase}`),
		...used.ambiguities.map((ambiguity) => `ambiguity:${ambiguity.phrase}`),
		...used.corrections.map((correction) => `correction:${correction.typed}`),
	]);

	return [
		...fresh.references.map((reference) => `reference:${reference.phrase}`),
		...fresh.ambiguities.map((ambiguity) => `ambiguity:${ambiguity.phrase}`),
		...fresh.corrections.map((correction) => `correction:${correction.typed}`),
	].some((phrase) => !known.has(phrase));
}
