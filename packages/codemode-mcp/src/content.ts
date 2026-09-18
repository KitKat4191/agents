import YAML from "yaml";

export interface Part {
	type: string;
	text?: string;
	data?: string;
	mimeType?: string;
	_meta?: Record<string, unknown>;
}

/* Matches the budget codemode's own responseText() applies before this sees the text. */
const maxResponseChars = 24_000;

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

/*
 * A structured result arrives as pretty JSON while a string arrives bare, so the only way to
 * tell them apart afterwards is whether the text is exactly what JSON.stringify would produce.
 * A .json file read through readFile is a string and must survive untouched; its trailing
 * newline is what keeps it from matching.
 */
function asYaml(text: string): { text: string; encoding: "yaml" | "text" } {
	const value = parseJson(text);

	if (typeof value !== "object" || !value) return { text, encoding: "text" };
	if (JSON.stringify(value, undefined, 2) !== text) return { text, encoding: "text" };

	const encoded = YAML.stringify(value);

	return encoded.length <= maxResponseChars
		? { text: encoded, encoding: "yaml" }
		: { text, encoding: "text" };
}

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
 * A module says what it is returning by wrapping it (`virtual:content`), and each wrapped export
 * leaves as its own content part: an image as an image, the rest as text naming its kind. What it
 * did not wrap stays one YAML part, as every result was before tagging existed.
 */
export function split(text: string): Part[] | undefined {
	const value = parseJson(text);

	if (isEnvelope(value)) return [label(undefined, value), part(undefined, value)];
	if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;

	const entries = Object.entries(value);
	const tagged = entries.filter(([, entry]) => isEnvelope(entry));

	if (tagged.length === 0) return undefined;

	const rest = Object.fromEntries(entries.filter(([, entry]) => !isEnvelope(entry)));
	const plain = Object.keys(rest).length > 0 ? textPart(JSON.stringify(rest, undefined, 2)) : undefined;
	/* Beside tagged parts the untagged one is the only unannounced block, which reads as a gap. */
	const remainder = plain
		? [announce(`exports — ${plain._meta?.["codemode/encoding"]}${extent(plain.text ?? "")}`), plain]
		: [];

	return [
		...remainder,
		...tagged.flatMap(([name, entry]) => [
			label(name, entry as Envelope),
			part(name, entry as Envelope),
		]),
	];
}

/*
 * Parts are drawn apart but read together: one part's text runs into the next, and `_meta` is
 * invisible to whoever reads them. So each tagged part is announced by one the row skips.
 */
/* How long a part is, when saying so tells a reader something one line does not. */
function extent(text: string): string {
	const lines = text.split("\n").length;

	return lines > 1 ? `, ${lines} lines` : "";
}

function announce(text: string): Part {
	return { type: "text", text: `[${text}]\n`, _meta: { "codemode/encoding": "label" } };
}

function label(name: string | undefined, envelope: Envelope): Part {
	const kind = envelope["codemode/content"];
	const language = envelope.language === undefined ? "" : `, ${envelope.language}`;
	const size = kind === "image" ? "" : extent(String(envelope.value));
	const called = name === undefined ? kind : `${name} — ${kind}`;

	return announce(`${called}${language}${size}`);
}

export function textPart(source: string): Part {
	const { text, encoding } = asYaml(source);

	return { type: "text", text, _meta: { "codemode/encoding": encoding } };
}
