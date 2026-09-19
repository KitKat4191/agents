import type { Elements, On } from "claude-code";

import { bounded } from "./bounded.ts";
import { type Call, Drawn, connector, costOf } from "./draw.tsx";
import { type Asking, type Naming, summaryFor } from "./summarise.ts";

/* The manifest's `mcpServers` seats the server under the plugin: mcp__plugin_<plugin>_<server>__<tool>. */
const tool = "mcp__plugin_codemode_codemode__code";

/* What the row calls it, in place of the seated id the header would otherwise spell out. */
const name = "code";

/* Said while the phrase is still being asked for, in its place. */
const thinking = "Thinking…";

/* A phrase and what the call cost, which the row says together or not at all. */
function said(phrase: string, cost: string | undefined): string {
	return cost === undefined ? phrase : `${phrase} (${cost})`;
}

/* What the header says the call is: the phrase naming it, else how many lines it wrote. */
function labelOf(naming: Naming, call: Call, source: string): Record<string, unknown> {
	const cost = costOf(call);

	if (naming.phrase) return { summary: said(naming.phrase, cost) };
	if (naming.pending) return { summary: said(thinking, cost) };

	return { lines: source.split("\n").length, ...(cost === undefined ? {} : { cost }) };
}

interface Asks {
	model: { complete: Asking["complete"] };
	ui: { invalidate: (event: "ui.render") => void };
}

/*
 * The few words naming a call, as a cheap model reads its module. Asked for once and answered
 * later, so a row draws its line count until it lands — and the model that wrote the module
 * spends nothing saying what it was doing.
 */
function phraseOf($: Asks, call: Call): Naming {
	const source = moduleOf(call);

	if (call.tool !== tool || source === undefined) return { pending: false };

	return summaryFor(
		{
			complete: (request) => $.model.complete(request),
			repaint: () => $.ui.invalidate("ui.render"),
		},
		call.tool_use_id ?? "",
		source,
	);
}

/* The module a call carries, drawn or not. */
function moduleOf(call: Call): string | undefined {
	const { code } = (call.input ?? {}) as { code?: unknown };

	return typeof code === "string" ? code.replace(/\s+$/u, "") : undefined;
}

/* Enough rows for any transcript a person scrolls back through, and bounded all the same. */
const remembered = 256;

/*
 * Which rows the person has flipped, and to what. The model's `showCode` is the default only:
 * it says whether a module looked worth reading, which whoever reads it may answer differently.
 */
const chosen = bounded<boolean>(remembered);

function drawsModule(call: Call): boolean {
	const { showCode } = (call.input ?? {}) as { showCode?: unknown };

	return chosen.get(call.tool_use_id ?? "") ?? showCode !== false;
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
 * Every call but one that passed `showCode: false`, with `summary` naming it in the header.
 *
 * @param on the engine's registrar
 */
/*
 * What the engine is handed: its header and no output, whichever way the row is showing, so that
 * its row is one line in both and the control beneath it never moves. Withholding the output is
 * also the only way to put anything above it. Omitted rather than blanked: `undefined` is not
 * plain data, and the rewrite is refused.
 */
function headed<Event extends { props: object }>(
	event: Event,
	header?: Record<string, unknown>,
): Event {
	const rest = Object.fromEntries(Object.entries(event.props).filter(([key]) => key !== "output"));

	return { ...event, props: header ? { ...rest, ...header } : rest } as Event;
}

/* The control that flips one row between the module and the engine's own line. */
function Control({
	Button,
	drawing,
	flip,
	id,
}: {
	Button: Elements["terminal"]["Button"];
	drawing: boolean;
	flip: () => void;
	id: string;
}) {
	return (
		<Button
			key={`codemode:raw:${id}`}
			label={drawing ? "show raw" : "show module"}
			plain
			dimColor
			onPress={flip}
		/>
	);
}

/*
 * Collapsed, `ToolGroup` draws one line naming the server and a count, and `ToolUse` never
 * renders — so a call's summary would never be seen. A rewrite of `calls` is ignored, leaving
 * only this: the group's own line, drawn by the engine, and the summaries listed under it.
 */
function collapsed(on: On) {
	on("ui.render", { component: "ToolGroup" }, ($, e, next) => {
		const calls = e.props.calls as unknown as Call[];
		/*
		 * This hook sees every group, not only ours: the engine's ToolGroup matcher takes no tool.
		 * So the calls are filtered here, and a group of anyone else's is left alone untouched.
		 */
		const named = calls.map((call) => phraseOf($, call));
		/* A group of eight would otherwise read as eight lines of "Thinking…"; only settled ones. */
		const summaries = calls
			.map((call, index) => ({ cost: costOf(call), phrase: named[index]?.phrase }))
			.filter((row): row is { cost: string | undefined; phrase: string } => row.phrase !== undefined)
			.map((row) => said(row.phrase, row.cost));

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
		const { Box, Button, Code, Markdown, Text } = table;
		const id = call.tool_use_id ?? "";
		const drawing = drawsModule(call);
		const header = drawing
			? { tool: name, input: labelOf(phraseOf($, call), call, source), isErrored: false }
			: undefined;
		const drawn = await next(headed(e, header) as never);

		return (
			<Box flexDirection="column">
				{drawn}
				<Control
					Button={Button}
					drawing={drawing}
					flip={() => {
						chosen.set(id, !drawing);
						$.ui.invalidate("ui.render");
					}}
					id={id}
				/>
				<Drawn
					Box={Box}
					Code={Code}
					Image={"Image" in table ? table.Image : undefined}
					Markdown={Markdown}
					Text={Text}
					call={call}
					raw={!drawing}
					source={drawing ? source : undefined}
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
