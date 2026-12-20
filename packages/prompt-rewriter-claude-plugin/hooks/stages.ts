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
	const end = reply.lastIndexOf("</rewrite>");
	const start = reply.lastIndexOf("<rewrite>", end);
	if (end === -1 || start === -1) return undefined;

	const text = reply.slice(start + "<rewrite>".length, end).trim();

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

export function wordDiff(before: string, after: string): DiffRun[] {
	const tokens = (text: string) => text.split(/(\s+|[.,!?;:"()]+)/).filter((token) => token !== "");
	const from = tokens(before);
	const to = tokens(after);
	const common = Array.from({ length: from.length + 1 }, () => new Array<number>(to.length + 1).fill(0));
	for (let i = from.length - 1; i >= 0; i--) {
		for (let j = to.length - 1; j >= 0; j--) {
			common[i]![j] =
				from[i] === to[j] ? common[i + 1]![j + 1]! + 1 : Math.max(common[i + 1]![j]!, common[i]![j + 1]!);
		}
	}

	const runs: DiffRun[] = [];
	const push = (kind: DiffRun["kind"], text: string) => {
		const last = runs.at(-1);
		if (last?.kind === kind) last.text += text;
		else runs.push({ kind, text });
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

export type MarkupSegment = { kind: "same"; text: string } | { kind: "changed"; removed: string; added: string };


export function markup(before: string, after: string): MarkupSegment[] {
	const segments: MarkupSegment[] = [];
	for (const run of wordDiff(before, after)) {
		const last = segments.at(-1);
		if (run.kind === "same") {
			segments.push({ kind: "same", text: run.text });
		} else if (last?.kind === "changed") {
			if (run.kind === "removed") last.removed += run.text;
			else last.added += run.text;
		} else {
			segments.push({ kind: "changed", removed: run.kind === "removed" ? run.text : "", added: run.kind === "added" ? run.text : "" });
		}
	}

	const words = (text: string) => text.split(/\s+/).filter((word) => word !== "").length;
	const size = (segment: MarkupSegment) =>
		segment.kind === "changed" ? Math.max(words(segment.removed), words(segment.added)) : 0;
	for (let index = 1; index < segments.length - 1; index++) {
		const [previous, current, following] = [segments[index - 1]!, segments[index]!, segments[index + 1]!];
		if (
			current.kind === "same" &&
			previous.kind === "changed" &&
			following.kind === "changed" &&
			words(current.text) <= Math.min(size(previous), size(following))
		) {
			segments.splice(index - 1, 3, {
				kind: "changed",
				removed: previous.removed + current.text + following.removed,
				added: previous.added + current.text + following.added,
			});
			index = Math.max(0, index - 2);
		}
	}

	return segments;
}
