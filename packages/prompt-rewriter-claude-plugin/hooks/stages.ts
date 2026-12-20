import type { Ambiguity, Correction, Extracted, Reference } from "../types";
import { EXTRACT, REWRITE } from "./prompts.ts";

export const NOTHING_EXTRACTED: Extracted = { references: [], ambiguities: [], identifiers: [], corrections: [] };

export function extractPrompt(text: string): string {
	return `${EXTRACT}\n\n<newest-message>\n${text}\n</newest-message>`;
}

export function rewritePrompt(text: string, references: Extracted): string {
	return `${REWRITE}\n\n<references>\n${JSON.stringify(references, null, 2)}\n</references>\n\n<prompt>\n${text}\n</prompt>`;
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
