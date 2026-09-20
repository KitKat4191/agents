import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { type Sandbox, banner, paths, provision, register, shellProvider } from "codemode-sandbox";
import { homedir } from "node:os";

import { z } from "zod";

import { parts, timed } from "./content.ts";
import { describe } from "./describe.ts";

const paramsSchema = {
	arguments: z
		.record(z.string(), z.unknown())
		.optional()
		.describe('Values the code imports from "virtual:arguments", rather than writing them into it.'),
	code: z
		.string()
		.describe("An ES module. It answers with what it exports, or with what its default export returns."),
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

/* The four are always there; a call's own arguments are not known until it makes one. */
register({
	name: "virtual:arguments",
	namespace: "args",
	methods: Object.keys(defaults()),
	types: [
		banner("arguments"),
		"",
		"// What every call is given. A call's own `arguments` arrive beside these, under their",
		"// own names, and override one of the same name.",
		"",
		"const args: {",
		"  /** The directory the server runs in. */",
		"  cwd: string;",
		"  /** The home directory of the user the server runs as. */",
		"  home: string;",
		'  /** What `process.platform` reports: "linux", "darwin", "win32", … */',
		"  platform: string;",
		"  /** A directory of your own. Keep intermediate results here rather than in an answer. */",
		"  scratch: string;",
		"};",
		"",
	].join("\n"),
});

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
				/* What it printed on the way is what says whether running it again is safe. */
				return { content: parts(`Error: ${outcome.error}`, outcome.logs), isError: true };
			}

			return {
				content: timed(parts(outcome.result, outcome.logs, outcome.exports), outcome.timing),
			};
		},
	);

	return server;
}
