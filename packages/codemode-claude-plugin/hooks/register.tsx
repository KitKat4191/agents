import type { Elements, On } from "claude-code";

import { bounded } from "./bounded.ts";
import { type Call, Drawn, connector, costOf, errorOf } from "./draw.tsx";
import { type Asking, type Naming, summaryFor } from "./summarise.ts";

/* The manifest's `mcpServers` seats the server under the plugin: mcp__plugin_<plugin>_<server>__<tool>. */
const tool = "mcp__plugin_codemode_codemode__code";

/* What the row calls it, in place of the seated id the header would otherwise spell out. */
const name = "code";

/* Said while the phrase is still being asked for, in its place. */
const thinking = "Thinking…";

/* A phrase and what the call cost, as the one label a row reads left to right. */
function said(phrase: string, cost: string | undefined): string {
	return cost === undefined ? phrase : `${phrase} · ${cost}`;
}

/*
 * The whole of what the header says, as one line: the tool, then the phrase naming the call —
 * or, until one comes back, how many lines it ran — and then what it cost.
 *
 * It goes in `tool`, which the engine prints as given. `input` is drawn as `key: value` per
 * entry, so a label put there is printed with the key in front of it.
 */
function headline(naming: Naming, call: Call, source: string): string {
	const lines = `${source.split("\n").length} lines`;
	const what = naming.phrase ?? (naming.pending ? thinking : lines);

	return said(`${name} · ${what}`, costOf(call));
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
 * Which rows the person has flipped, and to what. Every row draws its module until whoever is
 * reading says otherwise, which is theirs to say and was never the model's.
 */
const chosen = bounded<boolean>(remembered);

function drawsModule(call: Call): boolean {
	return chosen.get(call.tool_use_id ?? "") ?? true;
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
 * Every call, with `summary` naming it in the header.
 *
 * @param on the engine's registrar
 */
/*
 * What the engine is handed while the row draws its own: the header, and no output — which is
 * the only way to put anything above it. Omitted rather than blanked: `undefined` is not plain
 * data, and the rewrite is refused. A row handed back is handed back whole, this untouched.
 */
function headed<Event extends { props: object }>(
	event: Event,
	header: Record<string, unknown>,
): Event {
	const rest = Object.fromEntries(Object.entries(event.props).filter(([key]) => key !== "output"));

	return { ...event, props: { ...rest, ...header } } as Event;
}

/* The control that flips one row between the module and the engine's own line, at its foot. */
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
			.map((call, index) => ({
				cost: costOf(call),
				error: errorOf(call),
				phrase: named[index]?.phrase,
			}))
			.filter(
				(row): row is { cost: string | undefined; error: string | undefined; phrase: string } =>
					row.phrase !== undefined,
			)
			.map((row) => ({ error: row.error, said: said(row.phrase, row.cost) }));

		if (e.props.isExpanded || summaries.length === 0) return next(e);

		const { Box, Text } = $.ui.resolve(e);

		return (
			<Box flexDirection="column">
				{{ type: "engine", ref: 0 }}
				{summaries.map((summary) =>
					summary.error === undefined ? (
						<Text dimColor>{`${connector}${summary.said}`}</Text>
					) : (
						<Box flexDirection="row" gap={1}>
							<Text dimColor>{`${connector}${summary.said}`}</Text>
							<Text color="red">{summary.error}</Text>
						</Box>
					),
				)}
			</Box>
		);
	});
}

/*
 * The expanded transcript (ctrl+o, `--verbose`) draws each call as its own `ToolUse` row.
 * Here a props rewrite does reach the screen, so the escaped argument is cut to the header's
 * one line and the output withheld, and the module and what it answered are drawn underneath.
 *
 * A press hands the row back: the engine draws it as it draws any other tool's, escaped
 * argument and stored output and all, and the control is the only thing added to it.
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
		const header = { tool: headline(phraseOf($, call), call, source), input: {} };
		const drawn = drawing ? await next(headed(e, header) as never) : await next(e);

		return (
			<Box flexDirection="column">
				{drawn}
				{drawing ? (
					<Drawn
						Box={Box}
						Code={Code}
						Image={"Image" in table ? table.Image : undefined}
						Markdown={Markdown}
						Text={Text}
						call={call}
						source={source}
						withResult={!call.isErrored}
					/>
				) : undefined}
				<Control
					Button={Button}
					drawing={drawing}
					flip={() => {
						chosen.set(id, !drawing);
						$.ui.invalidate("ui.render");
					}}
					id={id}
				/>
			</Box>
		);
	});
}

export function register(on: On) {
	collapsed(on);
	expanded(on);
}
