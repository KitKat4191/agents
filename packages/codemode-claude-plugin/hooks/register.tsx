import type { On } from "claude-code";

const tool = "mcp__codemode__code";

/* What the row says the call is doing, in one word. */
function stateOf(props: { isErrored: boolean; isRunning: boolean }): string {
	if (props.isErrored) return "failed";

	return props.isRunning ? "running" : "ran";
}
const shownLines = 12;

/*
 * The codemode mod draws the tool's row; the MCP server runs the code.
 *
 * A `code` call is a whole ES module, and the transcript draws it as one escaped line built
 * from the model's input before any hook runs — docs/gotchas.md records the search for a way
 * around that, and a render hook is the way: the row is drawn here instead.
 *
 * @param on the engine's registrar
 */
export function register(on: On) {
	on("ui.render", { component: "ToolUse", props: { tool } }, ($, e, next) => {
		const { code } = (e.props.input ?? {}) as { code?: unknown };

		if (typeof code !== "string") return next(e);

		const { Box, Text } = $.ui.resolve(e);
		const lines = code.replace(/\s+$/u, "").split("\n");
		const shown = lines.slice(0, shownLines);
		const rest = lines.length - shown.length;
		const ran = stateOf(e.props);

		return (
			<Box flexDirection="column">
				<Text bold>{`code · ${lines.length} lines · ${ran}`}</Text>
				{shown.map((line) => (
					<Text dimColor>{`  ${line}`}</Text>
				))}
				{rest > 0 ? <Text dimColor>{`  … ${rest} more`}</Text> : undefined}
			</Box>
		);
	});
}
