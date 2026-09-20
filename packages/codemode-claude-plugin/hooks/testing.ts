import type { On } from "claude-code";

/* What both test files draw with: one call's row, and the readers that take a tree apart. */
export const tool = "mcp__plugin_codemode_codemode__code";

export const module = `import { readFile } from "state";

export default async function () {
	return readFile({ path: "/a.ts" });
}`;

export const result = "modules:\n  - sandbox\n  - state\ncount: 2\n";

export function contentPart(text: string, meta: Record<string, string>) {
	return { type: "text", text, _meta: meta };
}

export function row(props: Record<string, unknown>) {
	return {
		surface: "terminal" as const,
		component: "ToolUse" as const,
		requestId: "call-1",
		props: {
			tool_use_id: "call-1",
			tool,
			input: { code: module },
			output: [{ type: "text", text: result, _meta: { "codemode/encoding": "yaml" } }],
			isRunning: false,
			isErrored: false,
			isInterrupted: false,
			...props,
		},
	};
}

/* The text of a drawn tree, line by line, however the elements nest. */
export function lines(tree: unknown): string[] {
	if (typeof tree === "string") return [tree];
	if (Array.isArray(tree)) return tree.flatMap((child) => lines(child));

	const { children } = (tree ?? {}) as { children?: unknown };

	return children === undefined ? [] : lines(children);
}

/* The props of every element of one kind in a drawn tree, in the order they are drawn. */
export function elementsOf(tree: unknown, kind: string): Record<string, unknown>[] {
	if (typeof tree === "string") return [];
	if (Array.isArray(tree)) return tree.flatMap((child) => elementsOf(child, kind));

	const { type, props, children } = (tree ?? {}) as {
		type?: unknown;
		props?: Record<string, unknown>;
		children?: unknown;
	};

	if (type === kind && props) return [props];

	return children === undefined ? [] : elementsOf(children, kind);
}

export function blocks(tree: unknown): Record<string, unknown>[] {
	return elementsOf(tree, "Code");
}

export function prose(tree: unknown): Record<string, unknown>[] {
	return elementsOf(tree, "Markdown");
}

export function controls(tree: unknown): Record<string, unknown>[] {
	return elementsOf(tree, "Button");
}

/*
 * The engine's own row, so a test can tell where the hook put it — and what it says, which is
 * `tool` alone: the engine prints that as given, and draws `input` as `key: value` after it.
 */
export function beneath(on: On) {
	on("ui.render", ($, e) => ({
		type: "Text",
		children: [String((e.props as { tool: unknown }).tool)],
	}));
}

/* Every element of a drawn tree, named and in the order it is drawn. */
export function order(tree: unknown): string[] {
	if (typeof tree === "string") return [];
	if (Array.isArray(tree)) return tree.flatMap((child) => order(child));

	const { type, children } = (tree ?? {}) as { type?: unknown; children?: unknown };
	const here = typeof type === "string" ? [type] : [];

	return children === undefined ? here : [...here, ...order(children)];
}
