import { type Timing, truncateResponse, truncateResult } from "codemode-sandbox";

import { Buffer } from "node:buffer";
import YAML from "yaml";

interface TextPart {
	type: "text";
	text: string;
	_meta?: Record<string, unknown>;
}

interface ImagePart {
	type: "image";
	data: string;
	mimeType: string;
	_meta?: Record<string, unknown>;
}

export type Part = TextPart | ImagePart;

/* What a result may spend of the conversation it lands in. */
const budget = { maxChars: 24_000 };

/* Base64 spends four characters on every three bytes, so an intact payload is a multiple of four. */
const base64Quantum = 4;

/* How much of the data a refusal quotes back, which is enough to recognise what was passed. */
const refusalPreview = 80;

interface Envelope {
	"codemode/content": string;
	value: unknown;
	mimeType?: string;
	language?: string;
	alt?: string;
}

function isEnvelope(value: unknown): value is Envelope {
	return typeof value === "object" && value !== null && "codemode/content" in value;
}

/* How long a part is, when saying so tells a reader something one line does not. */
function extent(text: string): string {
	const lines = text.split("\n").length;

	return lines > 1 ? `, ${lines} lines` : "";
}

/*
 * Parts are drawn apart but read together: one part's text runs into the next, and `_meta` is
 * invisible to whoever reads them. So each part beyond the answer is announced by one the row skips.
 */
function announce(text: string): TextPart {
	return { type: "text", text: `[${text}]\n`, _meta: { "codemode/encoding": "label" } };
}

function label(name: string | undefined, envelope: Envelope): TextPart {
	const kind = envelope["codemode/content"];
	const language = envelope.language === undefined ? "" : `, ${envelope.language}`;
	const size = kind === "image" ? "" : extent(String(envelope.value));
	const called = name === undefined ? kind : `${name} — ${kind}`;

	return announce(`${called}${language}${size}`);
}

/* One tagged export, as the content part a front end can draw without guessing. */
function part(name: string | undefined, envelope: Envelope): Part {
	const kind = envelope["codemode/content"];
	const meta = {
		"codemode/encoding": kind,
		...(name === undefined ? {} : { "codemode/name": name }),
		...(envelope.language === undefined ? {} : { "codemode/language": envelope.language }),
		...(envelope.alt === undefined ? {} : { "codemode/alt": envelope.alt }),
	};

	if (kind === "image") {
		return {
			type: "image",
			data: String(envelope.value),
			mimeType: envelope.mimeType ?? "image/png",
			_meta: meta,
		};
	}

	return { type: "text", text: String(envelope.value), _meta: meta };
}

/*
 * An image part whose data is not base64 is refused by the protocol, and the refusal takes the
 * whole result with it, every other export included. So data that was never base64 leaves as the
 * text saying so. Nothing clips an image on the way here: the budget is for what the model reads.
 */
function whole(envelope: Envelope): Envelope {
	if (envelope["codemode/content"] !== "image") return envelope;

	const data = String(envelope.value);

	if (data.length % base64Quantum === 0 && /^[A-Za-z0-9+/]*={0,2}$/u.test(data)) return envelope;

	const shown = data.length > refusalPreview ? `${data.slice(0, refusalPreview)}…` : data;

	return {
		"codemode/content": "text",
		value: `the image data is not base64, which the protocol refuses: ${JSON.stringify(shown)}`,
	};
}

/* A tagged export leaves as two parts: the label the row skips, and then the part itself. */
function tagging(name: string | undefined, tagged: Envelope): Part[] {
	const envelope = whole(tagged);

	return [label(name, envelope), part(name, envelope)];
}

/*
 * The budget holds for every value the model reads: a string is clipped where it stands, and
 * anything else is shrunk structurally so what is left is still the shape it was. A scalar reads
 * as itself, a structure as YAML, and a string as the string — which is what keeps a .json file
 * read off disk exactly as it was written.
 */
export function textPart(value: unknown, within = budget): TextPart {
	if (typeof value === "string") {
		return { type: "text", text: truncateResponse(value, within), _meta: { "codemode/encoding": "text" } };
	}

	if (typeof value !== "object" || value === null) {
		return { type: "text", text: String(value), _meta: { "codemode/encoding": "text" } };
	}

	const shrunk = truncateResult(value, within);

	return {
		type: "text",
		text: YAML.stringify(shrunk, { lineWidth: 0, blockQuote: "literal" }),
		_meta: { "codemode/encoding": "yaml" },
	};
}

/* PNG, JPEG and GIF, known by the bytes they open with rather than by any name given them. */
const signatures = [
	{ mimeType: "image/png", magic: "89504e470d0a1a0a" },
	{ mimeType: "image/jpeg", magic: "ffd8ff" },
	{ mimeType: "image/gif", magic: "47494638" },
];

/* Enough of the head to hold the longest signature above. */
const signatureBytes = 8;

/* A unified diff's hunk header, which is the one line no other format writes. */
const hunk = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/mu;

/*
 * What a value says about itself in its own bytes. A fetched document is tagged in the sandbox
 * from the content type it was served with; these two never had one — a file read off disk is
 * bytes, and a diff is built here — so they are known structurally or not at all. Nothing reads
 * prose and decides what it resembles, which is the guess that recoloured a page's heading once.
 */
function recognised(value: unknown): Envelope | undefined {
	if (value instanceof Uint8Array) {
		const head = Buffer.from(value.subarray(0, signatureBytes)).toString("hex");
		const signature = signatures.find((entry) => head.startsWith(entry.magic));

		if (signature === undefined) return undefined;

		return {
			"codemode/content": "image",
			value: Buffer.from(value).toString("base64"),
			mimeType: signature.mimeType,
		};
	}

	if (typeof value === "string" && hunk.test(value)) return { "codemode/content": "diff", value };

	return undefined;
}

/* A module's own tag beats what the value would otherwise be taken for. */
function envelopeOf(value: unknown): Envelope | undefined {
	return isEnvelope(value) ? value : recognised(value);
}

/*
 * An export the module did not tag, encoded as what it is on its own: a string as the text it is,
 * anything else as YAML. Bundling them into one object made every string YAML, which folded it.
 */
function plainly(value: unknown, within: { maxChars: number }): Envelope {
	const encoded = textPart(value, within);

	return {
		"codemode/content": String(encoded._meta?.["codemode/encoding"] ?? "text"),
		value: encoded.text,
	};
}

/*
 * Each export leaves as its own part, named and saying what it is: an image as an image, a diff
 * as a diff, a string as its text, the rest as YAML. A default export answered with one value
 * instead, and there is no name to put on that.
 *
 * The budget is spent across them in order, so a result as a whole still costs what it always did.
 */
function answered(value: unknown, exports: boolean): Part[] {
	const only = envelopeOf(value);

	if (only !== undefined) return tagging(undefined, only);
	if (!exports || typeof value !== "object" || value === null) return [textPart(value)];

	const exported = value as Record<string, unknown>;

	let remaining = budget.maxChars;

	return Object.entries(exported).flatMap(([name, entry]) => {
		const envelope = envelopeOf(entry) ?? plainly(entry, { maxChars: remaining });

		remaining = Math.max(0, remaining - String(envelope.value).length);

		return tagging(name, envelope);
	});
}

/* What a call answered with, and after it whatever the module printed on the way. */
/*
 * Where the call's time went, carried where only a front end reads it: `_meta` never reaches the
 * model, so a row can say what a call cost without the answer paying for the sentence.
 */
export function timed(content: Part[], timing: Timing | undefined): Part[] {
	const [first, ...rest] = content;

	if (first === undefined || timing === undefined) return content;

	return [{ ...first, _meta: { ...first._meta, "codemode/timing": JSON.stringify(timing) } }, ...rest];
}

/*
 * Parts are drawn apart and read together: one part's text runs into the next, so a value that
 * does not end in a newline welds itself to the label after it — which every export but the last
 * one does. Each label past the first starts a line; a value is left as the module wrote it.
 */
function separated(content: Part[]): Part[] {
	return content.map((entry, index) =>
		index > 0 && entry.type === "text" && entry._meta?.["codemode/encoding"] === "label"
			? { ...entry, text: `\n${entry.text}` }
			: entry,
	);
}

export function parts(value: unknown, logs: string[] = [], exports = false): Part[] {
	if (logs.length === 0) return separated(answered(value, exports));

	const printed = logs.join("\n");

	return separated([
		...answered(value, exports),
		announce(`console${extent(printed)}`),
		{ type: "text", text: truncateResponse(printed, budget), _meta: { "codemode/encoding": "text" } },
	]);
}
