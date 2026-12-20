import type { Ambiguity, Change, Correction, Extracted, Reference } from "../types";
import { EXPLAIN, EXTRACT, REWRITE } from "./prompts.ts";

export const NOTHING_EXTRACTED: Extracted = { references: [], ambiguities: [], identifiers: [], corrections: [] };

export function extractPrompt(text: string): string {
	return `${EXTRACT}\n\n<newest-message>\n${text}\n</newest-message>`;
}

export function explainPrompt(typed: string, rewrite: string): string {
	return `${EXPLAIN}\n\n<typed>\n${typed}\n</typed>\n\n<rewrite>\n${rewrite}\n</rewrite>`;
}

export function rewritePrompt(text: string, references: Extracted): string {
	return `${REWRITE}\n\n<references>\n${JSON.stringify(references, null, 2)}\n</references>\n\n<prompt>\n${text}\n</prompt>`;
}

function lastElement(reply: string, name: string): string | undefined {
	const end = reply.lastIndexOf(`</${name}>`);
	const start = reply.lastIndexOf(`<${name}>`, end);
	if (end === -1 || start === -1) return undefined;

	return reply.slice(start + name.length + 2, end).trim();
}

export function parseRewrite(reply: string): string | undefined {
	const text = lastElement(reply, "rewrite");

	return text === "" ? undefined : text;
}

export function parseChanges(reply: string): Change[] {
	const listed = lastElement(reply, "changes");
	if (listed === undefined) return [];

	let value: unknown;
	try {
		value = JSON.parse(listed);
	} catch {
		return [];
	}

	return Array.isArray(value)
		? value.filter(
				(change): change is Change =>
					isRecord(change) && isText(change.typed) && isText(change.rewritten) && isText(change.why),
			)
		: [];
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
	const from = before.split(/(\s+)/).filter((token) => token !== "");
	const to = after.split(/(\s+)/).filter((token) => token !== "");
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
