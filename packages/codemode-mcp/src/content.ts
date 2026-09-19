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
export function textPart(value: unknown): TextPart {
	if (typeof value === "string") {
		return { type: "text", text: truncateResponse(value, budget), _meta: { "codemode/encoding": "text" } };
	}

	if (typeof value !== "object" || value === null) {
		return { type: "text", text: String(value), _meta: { "codemode/encoding": "text" } };
	}

	const shrunk = truncateResult(value, budget);

	return { type: "text", text: YAML.stringify(shrunk), _meta: { "codemode/encoding": "yaml" } };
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
 * A module says what it is returning by wrapping it (`virtual:content`), and each wrapped export
 * leaves as its own content part: an image as an image, the rest as text naming its kind. What it
 * did not wrap stays one part, as every result was before tagging existed.
 */
function answered(value: unknown): Part[] {
	const only = envelopeOf(value);

	if (only !== undefined) return tagging(undefined, only);
	if (typeof value !== "object" || value === null || Array.isArray(value)) return [textPart(value)];

	const entries = Object.entries(value).map(([name, entry]) => [name, entry, envelopeOf(entry)] as const);
	const tagged = entries.filter((entry) => entry[2] !== undefined);

	if (tagged.length === 0) return [textPart(value)];

	const rest = Object.fromEntries(entries.filter((entry) => entry[2] === undefined).map(([name, entry]) => [name, entry]));
	const plain = Object.keys(rest).length > 0 ? textPart(rest) : undefined;
	/* Beside tagged parts the untagged one is the only unannounced block, which reads as a gap. */
	const remainder = plain
		? [announce(`exports — ${plain._meta?.["codemode/encoding"]}${extent(plain.text ?? "")}`), plain]
		: [];

	return [...remainder, ...tagged.flatMap(([name, , envelope]) => tagging(name, envelope as Envelope))];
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

export function parts(value: unknown, logs: string[] = []): Part[] {
	if (logs.length === 0) return answered(value);

	const printed = logs.join("\n");

	return [
		...answered(value),
		announce(`console${extent(printed)}`),
		{ type: "text", text: truncateResponse(printed, budget), _meta: { "codemode/encoding": "text" } },
	];
}
