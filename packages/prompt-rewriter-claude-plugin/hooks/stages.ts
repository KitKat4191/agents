import type { Ambiguity, Correction, Extracted, Reference } from "../types";
import { EXTRACT, REWRITE } from "./prompts.ts";

export const NOTHING_EXTRACTED: Extracted = { references: [], ambiguities: [], identifiers: [], corrections: [] };

export function extractPrompt(text: string): string {
	return `${EXTRACT}\n\n<newest-message>\n${text}\n</newest-message>`;
}

export function rewritePrompt(text: string, references: Extracted): string {
	return `${REWRITE}\n\n<references>\n${JSON.stringify(references, null, 2)}\n</references>\n\n<prompt>\n${text}\n</prompt>`;
}

export function parseRewrite(reply: string): string | undefined {
	const OPEN = "<rewrite>";
	const CLOSE = "</rewrite>";
	let depth = 0;
	let start = -1;
	let last: string | undefined;

	for (let index = 0; index < reply.length; ) {
		if (reply.startsWith(OPEN, index)) {
			if (depth === 0) start = index + OPEN.length;
			depth++;
			index += OPEN.length;
		} else if (reply.startsWith(CLOSE, index) && depth > 0) {
			depth--;
			if (depth === 0) last = reply.slice(start, index);
			index += CLOSE.length;
		} else {
			index++;
		}
	}

	const text = last?.trim();

	return text === "" ? undefined : text;
}

export function parseExtracted(reply: string): Extracted | undefined {
	const start = reply.indexOf("{");
	const end = reply.lastIndexOf("}");
	if (start === -1 || end < start) return undefined;

	let value: unknown;
	try {
		value = JSON.parse(reply.slice(start, end + 1));
	} catch {
		return undefined;
	}
	if (!isRecord(value)) return undefined;

	const references = listOf(value.references, parseReference);
	const ambiguities = listOf(value.ambiguities, parseAmbiguity);
	const identifiers = listOf(value.identifiers, (item) => (isText(item) ? item : undefined));
	const corrections = listOf(value.corrections, parseCorrection);
	if (!references || !ambiguities || !identifiers || !corrections) return undefined;

	return { references, ambiguities, identifiers, corrections };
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

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isText(value: unknown): value is string {
	return typeof value === "string" && value.trim() !== "";
}

function listOf<T>(value: unknown, parseItem: (item: unknown) => T | undefined): T[] | undefined {
	if (value === undefined) return [];
	if (!Array.isArray(value)) return undefined;

	return value.flatMap((item) => {
		const parsed = parseItem(item);

		return parsed === undefined ? [] : [parsed];
	});
}

function parseReference(item: unknown): Reference | undefined {
	if (!isRecord(item) || !isText(item.phrase) || !isText(item.refersTo)) return undefined;

	return {
		phrase: item.phrase,
		refersTo: item.refersTo,
		...(isText(item.relation) && { relation: item.relation }),
		...(item.isOutsideConversation === true && { isOutsideConversation: true }),
	};
}

function parseAmbiguity(item: unknown): Ambiguity | undefined {
	if (!isRecord(item) || !isText(item.phrase) || !Array.isArray(item.readings)) return undefined;
	const readings = item.readings.filter(isText).slice(0, 4);

	return readings.length >= 2 ? { phrase: item.phrase, readings } : undefined;
}

function parseCorrection(item: unknown): Correction | undefined {
	if (!isRecord(item) || !isText(item.meant) || !isText(item.typed)) return undefined;

	return { meant: item.meant, typed: item.typed };
}

export type DiffRun = { kind: "same" | "added" | "removed"; text: string };

type TokenRun = { kind: DiffRun["kind"]; tokens: string[] };

function tokenDiff(from: string[], to: string[]): TokenRun[] {
	const common = Array.from({ length: from.length + 1 }, () => new Array<number>(to.length + 1).fill(0));
	for (let i = from.length - 1; i >= 0; i--) {
		for (let j = to.length - 1; j >= 0; j--) {
			common[i]![j] =
				from[i] === to[j] ? common[i + 1]![j + 1]! + 1 : Math.max(common[i + 1]![j]!, common[i]![j + 1]!);
		}
	}

	const runs: TokenRun[] = [];
	const push = (kind: DiffRun["kind"], token: string) => {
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

export function wordDiff(before: string, after: string): DiffRun[] {
	const tokens = (text: string) => text.split(/(\s+|[.,!?;:"()]+)/).filter((token) => token !== "");

	return tokenDiff(tokens(before), tokens(after)).map((run) => ({ kind: run.kind, text: run.tokens.join("") }));
}

export type DiffDecoration = {
	start: number;
	end: number;
	virtualText?: string;
	color: "diffAddedWord" | "diffRemovedWord";
	strikethrough?: true;
};

export function diffDecorations(runs: DiffRun[]): DiffDecoration[] {
	let offset = 0;

	return runs.flatMap((run): DiffDecoration[] => {
		if (run.kind === "removed") {
			return [{ start: offset, end: offset, virtualText: run.text, color: "diffRemovedWord", strikethrough: true }];
		}
		const start = offset;
		offset += run.text.length;

		return run.kind === "added" ? [{ start, end: offset, color: "diffAddedWord" }] : [];
	});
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
