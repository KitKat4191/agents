import { exec } from "node:child_process";
import { promisify } from "node:util";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

const run = promisify(exec);

function text(value: unknown) {
	return { content: [{ type: "text" as const, text: JSON.stringify(value) }] };
}

export function capabilityServer(): McpServer {
	const server = new McpServer({ name: "host", version: "1.0.0" });

	server.registerTool(
		"sh",
		{
			description: "Run a shell command on the host and return its stdout, stderr and exit code.",
			inputSchema: {
				command: z.string().describe("Command line, interpreted by sh"),
				cwd: z.string().optional().describe("Absolute working directory"),
			},
		},
		async ({ command, cwd }) => {
			try {
				const { stdout, stderr } = await run(command, { cwd: cwd ?? process.cwd() });
				return text({ stdout, stderr, exitCode: 0 });
			} catch (error) {
				const failure = error as { stdout?: string; stderr?: string; code?: number };
				return text({
					stdout: failure.stdout ?? "",
					stderr: failure.stderr ?? "",
					exitCode: failure.code ?? 1,
				});
			}
		},
	);

	return server;
}
