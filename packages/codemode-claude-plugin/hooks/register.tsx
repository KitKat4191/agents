import type { Elements, On } from "claude-code";

/* The manifest's `mcpServers` seats the server under the plugin: mcp__plugin_<plugin>_<server>__<tool>. */
const tool = "mcp__plugin_codemode_codemode__code";

/* What the row calls it, in place of the seated id the header would otherwise spell out. */
const name = "code";

/* `Code` refuses a longer `source`, and a refused tree costs the whole row. */
const sourceLimit = 10_000;

/* `Image` is drawn over a box of cells and needs its size; a picture has no say in the terminal. */
const imageColumns = 60;
const imageRows = 20;

/* What the engine marks a row's result with, so this one reads as a result too. */
const connector = "  ⎿  ";

interface Call {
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
	name?: string;
	language?: string;
	alt?: string;
	data?: string;
	mimeType?: string;
}

type Table = Pick<Elements["terminal"], "Box" | "Code" | "Markdown" | "Text"> & {
	Image?: Elements["terminal"]["Image"];
};

/* The few words a call gave naming what it does, if it gave any. */
function summaryOf(call: Call): string | undefined {
	const { summary } = (call.input ?? {}) as { summary?: unknown };

	return typeof summary === "string" && summary.trim() !== "" ? summary : undefined;
}

/* What the header says the call is: the summary it gave, else how many lines it wrote. */
function labelOf(call: Call, source: string): Record<string, unknown> {
	const summary = summaryOf(call);

	return summary ? { summary } : { lines: source.split("\n").length };
}

/* The module a call asked to have drawn, or nothing when it did not ask or carries no code. */
function moduleOf(call: Call): string | undefined {
	const { code, showCode } = (call.input ?? {}) as { code?: unknown; showCode?: unknown };

	if (typeof code !== "string" || showCode !== true) return undefined;

	return code.replace(/\s+$/u, "");
}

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
		return <Code source={text} format="diff" wrap="truncate-end" />;
	}

	return language ? (
		<Code source={text} language={language} wrap="truncate-end" />
	) : (
		<Markdown text={text} />
	);
}

/* One call's module, and under the mark every tool's output carries, what it answered. */
function Drawn({
	Box,
	Code,
	Image,
	Markdown,
	Text,
	call,
	withResult,
}: Table & { call: Call; withResult: boolean }) {
	const source = moduleOf(call) ?? "";
	/* A label is for whoever reads the parts as text; the row names each block itself. */
	const results = (withResult ? resultsOf(call) : []).filter(
		(part) => part.encoding !== "label" && (part.text || part.data),
	);

	return (
		<Box flexDirection="column">
			<Code
				source={source.slice(0, sourceLimit)}
				language="typescript"
				startLine={1}
				wrap="truncate-end"
			/>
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

/*
 * The codemode mod draws the tool's row; the MCP server runs the code.
 *
 * A `code` call is a whole ES module, and the transcript draws it as one escaped line built from
 * the model's input before any hook runs — docs/gotchas.md records the search for a way around
 * that, and a render hook is the way.
 *
 * The site is `ToolUse`, which renders only while the transcript is expanded (ctrl+o,
 * `--verbose`); collapsed, `ToolGroup` draws one summary line and this never fires. A rewrite of
 * `ToolGroup.calls` is ignored, so that is the one view the row can change.
 *
 * Only a call that asked for it: `showCode` is the opt-in, and `summary` names it in the header.
 *
 * @param on the engine's registrar
 */
/*
 * Collapsed, `ToolGroup` draws one line naming the server and a count, and `ToolUse` never
 * renders — so a call's summary would never be seen. A rewrite of `calls` is ignored, leaving
 * only this: the group's own line, drawn by the engine, and the summaries listed under it.
 */
function collapsed(on: On) {
	on("ui.render", { component: "ToolGroup" }, ($, e, next) => {
		const calls = e.props.calls as unknown as Call[];
		const summaries = calls
			.map((call) => summaryOf(call))
			.filter((summary): summary is string => summary !== undefined);

		if (e.props.isExpanded || summaries.length === 0) return next(e);

		const { Box, Text } = $.ui.resolve(e);

		return (
			<Box flexDirection="column">
				{{ type: "engine", ref: 0 }}
				{summaries.map((summary) => (
					<Text dimColor>{`${connector}${summary}`}</Text>
				))}
			</Box>
		);
	});
}

/*
 * The expanded transcript (ctrl+o, `--verbose`) draws each call as its own `ToolUse` row.
 * Here a props rewrite does reach the screen, so the escaped argument is cut to the line count
 * and the output withheld, and the module and what it answered are drawn underneath.
 */
function expanded(on: On) {
	on("ui.render", { component: "ToolUse", props: { tool } }, async ($, e, next) => {
		const call = e.props as unknown as Call;
		const source = moduleOf(call);

		if (source === undefined) return next(e);

		const table = $.ui.resolve(e);
		const { Box, Code, Markdown, Text } = table;
		const Image = "Image" in table ? table.Image : undefined;
		/* Omitted rather than blanked: `undefined` is not plain data, and the rewrite is refused. */
		const rest = Object.fromEntries(
			Object.entries(e.props).filter(([key]) => key !== "output"),
		);
		const drawn = await next({
			...e,
			props: {
				...rest,
				tool: name,
				input: labelOf(call, source),
				isErrored: false,
			} as never,
	});

	return (
		<Box flexDirection="column">
			{drawn}
			<Drawn
				Box={Box}
				Code={Code}
					Image={Image}
				Markdown={Markdown}
				Text={Text}
				call={call}
				withResult={!call.isErrored}
			/>
		</Box>
	);
	});
}

export function register(on: On) {
	collapsed(on);
	expanded(on);
}
