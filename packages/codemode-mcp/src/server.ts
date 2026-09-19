import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { type Sandbox, paths, provision, shellProvider } from "codemode-sandbox";
import { homedir } from "node:os";

import { z } from "zod";

import { parts } from "./content.ts";
import { describe } from "./describe.ts";

const paramsSchema = {
	arguments: z
		.record(z.string(), z.unknown())
		.optional()
		.describe('Values the code imports from "virtual:arguments", rather than writing them into it.'),
	code: z
		.string()
		.describe("An ES module. It answers with what it exports, or with what its default export returns."),
	summary: z
		.string()
		.optional()
		.describe(
			"What the code above is doing, as a gerund phrase of a few words, for the transcript row: " +
				'"Reading the manifest", "Counting the tests". Sentence case, no trailing period.',
		),
	showCode: z
		.boolean()
		.optional()
		.describe(
			"Draw the module in the transcript, line by line, in place of the one escaped line a tool row shows. " +
				"On by default; pass false to keep the one line.",
		),
};

/*
 * What every call is given without asking, and what a call's own arguments override. They are
 * what a module would otherwise ask the host for, so `virtual:arguments` always has something.
 */
function defaults(): Record<string, unknown> {
	return { cwd: process.cwd(), home: homedir(), platform: process.platform, scratch: paths.scratch };
}

export async function codeServer(executor: Sandbox): Promise<McpServer> {
	const server = new McpServer({ name: "codemode", version: "1.0.0" });
	const shell = shellProvider();

	await provision();

	server.registerTool(
		"code",
		{
			description: describe(paths),
			// Claude Code defers MCP tools behind tool search unless a tool marks itself always-loaded.
			// <https://code.claude.com/docs/en/mcp>
			_meta: { "anthropic/alwaysLoad": true },
			inputSchema: paramsSchema,
		},
		async ({ code, arguments: given }) => {
			const outcome = await executor.execute(code, [shell], { ...defaults(), ...given });

			if (outcome.error !== undefined) {
				return { content: [{ type: "text" as const, text: `Error: ${outcome.error}` }], isError: true };
			}

			return { content: parts(outcome.result, outcome.logs) };
		},
	);

	return server;
}
