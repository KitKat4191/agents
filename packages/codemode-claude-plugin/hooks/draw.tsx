import type { Elements } from "claude-code";

/* `Code` refuses a longer `source`, and a refused tree costs the whole row. */
const sourceLimit = 10_000;

/* `Image` is drawn over a box of cells and needs its size; a picture has no say in the terminal. */
const imageColumns = 60;
const imageRows = 20;

/* What the engine marks a row's result with, so this one reads as a result too. */
export const connector = "  ⎿  ";

export interface Call {
	tool_use_id?: string;
	tool: string;
	input: unknown;
	isRunning: boolean;
	isErrored: boolean;
	isInterrupted: boolean;
	output?: unknown;
}

interface Part {
	text: string;
	encoding: string;
	timing?: string;
	name?: string;
	language?: string;
	alt?: string;
	data?: string;
	mimeType?: string;
}

export type Table = Pick<Elements["terminal"], "Box" | "Code" | "Markdown" | "Text"> & {
	Image?: Elements["terminal"]["Image"];
};

interface Raw {
	type?: unknown;
	text?: unknown;
	data?: unknown;
	mimeType?: unknown;
	_meta?: Record<string, unknown>;
}

function said(meta: Record<string, unknown> | undefined, key: string): string | undefined {
	const value = meta?.[`codemode/${key}`];

	return typeof value === "string" ? value : undefined;
}

/*
 * What the group would have drawn under the call, which this row withholds so the module can go
 * first. Each part says what it is: the server tags a module's own `virtual:content` exports, and
 * marks everything else with what it serialised (codemode-mcp/src/server.ts).
 */
function resultsOf(call: Call): Part[] {
	/* The stored text carries its own `Error:` twice; the engine shows one, so this does too. */
	if (call.isErrored) {
		return [
			{ text: String(call.output ?? "").replace(/^Error: (?=Error: )/u, ""), encoding: "error" },
		];
	}

	const parts = (Array.isArray(call.output) ? call.output : []) as Raw[];

	return parts.map((part) => ({
		text: typeof part.text === "string" ? part.text : "",
		encoding: said(part._meta, "encoding") ?? "text",
		timing: said(part._meta, "timing"),
		name: said(part._meta, "name"),
		language: said(part._meta, "language"),
		alt: said(part._meta, "alt"),
		data: typeof part.data === "string" ? part.data : undefined,
		mimeType: typeof part.mimeType === "string" ? part.mimeType : undefined,
	}));
}

function isJson(text: string): boolean {
	try {
		return typeof JSON.parse(text) === "object";
	} catch {
		return false;
	}
}

/*
 * Which language the result block declares, or none for the prose a returned string is.
 *
 * The encoding is the server's word, not a guess, and sniffing the text cannot replace it: a
 * config file read off disk is a returned string whose every line is a valid mapping key, and
 * a fetched page can open on one too. JSON is the exception a parser settles on its own.
 */
function languageOf({ encoding, language, text }: Part): string | undefined {
	if (encoding === "code") return language ?? "typescript";
	if (encoding === "yaml") return "yaml";
	if (encoding === "markdown" || encoding === "text") return isJson(text) ? "json" : undefined;

	return undefined;
}

/*
 * One part, drawn as what it says it is: a failure in red, a patch through the engine's diff
 * renderer, tagged or serialised source as highlighted code, a picture where the surface can draw
 * one, and anything else as the prose a returned string is.
 */
function Body({ Code, Image, Markdown, Text, part }: Table & { part: Part }) {
	const text = part.text.slice(0, sourceLimit);
	const language = languageOf(part);

	if (part.encoding === "error") return <Text color="red">{text}</Text>;

	if (part.encoding === "image" && part.data && Image) {
		return (
			<Image
				source={{ png: part.data }}
				alt={part.alt ?? "an image the call returned"}
				columns={imageColumns}
				rows={imageRows}
			/>
		);
	}

	if (part.encoding === "diff") {
		return <Code source={text} format="diff" />;
	}

	return language ? (
		<Code source={text} language={language} />
	) : (
		<Markdown text={text} />
	);
}


/* Four characters to a token is the estimate every context readout here is made of. */
const perToken = 4;

/* A thousand of them is where the count stops being worth reading in full. */
const thousand = 1000;

function count(tokens: number): string {
	return tokens < thousand ? `${tokens} tokens` : `${Math.round(tokens / thousand)}k tokens`;
}

function elapsed(ms: number): string {
	return ms < thousand ? `${ms}ms` : `${Math.round(ms / thousand)}s`;
}

/*
 * What the call cost, for the person reading the row: how long it ran, and roughly what its
 * answer spends of the context — which is the whole of what the tool is for.
 */
export function costOf(call: Call): string | undefined {
	const parts = resultsOf(call);
	const carried = parts.find((part) => part.timing !== undefined)?.timing;

	if (carried === undefined) return undefined;

	const { total } = JSON.parse(carried) as { total: number };
	const characters = parts.reduce((sum, part) => sum + part.text.length, 0);

	return `${elapsed(total)} · ${count(Math.round(characters / perToken))}`;
}

/*
 * Raw on both halves: the escaped input the engine drew above, and here the parts run together
 * exactly as the model reads them — labels, tags and all, and nothing highlighted.
 */
function Plain({ Box, Text, parts }: Pick<Table, "Box" | "Text"> & { parts: Part[] }) {
	const text = parts.map((part) => part.text).join("");

	return (
		<Box flexDirection="row">
			<Text dimColor>{connector}</Text>
			<Text>{text.slice(0, sourceLimit)}</Text>
		</Box>
	);
}

/* One call's module, and under the mark every tool's output carries, what it answered. */
export function Drawn({
	Box,
	Code,
	Image,
	Markdown,
	Text,
	call,
	raw,
	source,
	withResult,
}: Table & { call: Call; raw?: boolean; source?: string; withResult: boolean }) {
	const parts = withResult ? resultsOf(call) : [];

	if (raw) return <Plain Box={Box} Text={Text} parts={parts} />;

	/* A label is for whoever reads the parts as text; the row names each block itself. */
	const results = parts.filter((part) => part.encoding !== "label" && (part.text || part.data));

	return (
		<Box flexDirection="column">
			{source === undefined ? undefined : (
				<Code source={source.slice(0, sourceLimit)} language="typescript" startLine={1} />
			)}
			{results.map((part) => (
				<Box flexDirection="row">
					<Text dimColor>{connector}</Text>
					<Box flexDirection="column">
						{part.name ? <Text dimColor>{part.name}</Text> : undefined}
						<Body
							Box={Box}
							Code={Code}
							Image={Image}
							Markdown={Markdown}
							Text={Text}
							part={part}
						/>
					</Box>
				</Box>
			))}
		</Box>
	);
}
