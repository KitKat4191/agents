import type { Elements, On } from "claude-code";

/* The manifest's `mcpServers` seats the server under the plugin: mcp__plugin_<plugin>_<server>__<tool>. */
const tool = "mcp__plugin_codemode_codemode__code";

/* What the row calls it, in place of the seated id the header would otherwise spell out. */
const name = "code";

/* `Code` refuses a longer `source`, and a refused tree costs the whole row. */
const sourceLimit = 10_000;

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
}

type Table = Pick<Elements["terminal"], "Box" | "Code" | "Markdown" | "Text">;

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

/*
 * What the group would have drawn under the call, which this row withholds so the module can go
 * first. A failed call's text arrives as a bare string; a successful one's as content parts, each
 * marked by the server with what it serialised (codemode-mcp/src/server.ts).
 */
function resultOf(call: Call): Part {
	/* The stored text carries its own `Error:` twice; the engine shows one, so this does too. */
	if (call.isErrored) {
		return { text: String(call.output ?? "").replace(/^Error: (?=Error: )/u, ""), encoding: "error" };
	}

	const parts = (Array.isArray(call.output) ? call.output : []) as {
		text?: unknown;
		_meta?: { "codemode/encoding"?: unknown };
	}[];
	const texts = parts.filter((part) => typeof part.text === "string");
	const encoding = texts[0]?._meta?.["codemode/encoding"];

	return {
		text: texts.map((part) => part.text as string).join(""),
		encoding: typeof encoding === "string" ? encoding : "text",
	};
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
function languageOf({ encoding, text }: Part): string | undefined {
	if (encoding === "yaml") return "yaml";

	return isJson(text) ? "json" : undefined;
}

/* A failed call's text in red, a structured return in a code block, a returned string as prose. */
function Body({ Code, Markdown, Text, part }: Table & { part: Part }) {
	const text = part.text.slice(0, sourceLimit);
	const language = languageOf(part);

	if (part.encoding === "error") return <Text color="red">{text}</Text>;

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
	Markdown,
	Text,
	call,
	withResult,
}: Table & { call: Call; withResult: boolean }) {
	const source = moduleOf(call) ?? "";
	const result = withResult ? resultOf(call) : { text: "", encoding: "text" };

	return (
		<Box flexDirection="column">
			<Code
				source={source.slice(0, sourceLimit)}
				language="typescript"
				startLine={1}
				wrap="truncate-end"
			/>
			{result.text ? (
				<Box flexDirection="row">
					<Text dimColor>{connector}</Text>
					<Box flexDirection="column">
						<Body Box={Box} Code={Code} Markdown={Markdown} Text={Text} part={result} />
					</Box>
				</Box>
			) : undefined}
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

		const { Box, Code, Markdown, Text } = $.ui.resolve(e);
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
