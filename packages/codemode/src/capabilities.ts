import { exec } from "node:child_process";
import { glob, readFile, writeFile } from "node:fs/promises";
import { promisify } from "node:util";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

const run = promisify(exec);

function text(value: unknown) {
	return { content: [{ type: "text" as const, text: JSON.stringify(value) }] };
}

function registerFiles(server: McpServer) {
	server.registerTool(
		"readFile",
		{
			description: "Read a UTF-8 file and return its contents.",
			inputSchema: { path: z.string().describe("Absolute path to the file") },
		},
		async ({ path }) => text(await readFile(path, "utf8")),
	);

	server.registerTool(
		"writeFile",
		{
			description: "Create or replace a UTF-8 file. Returns the number of bytes written.",
			inputSchema: {
				path: z.string().describe("Absolute path to the file"),
				contents: z.string().describe("Full contents to write"),
			},
		},
		async ({ path, contents }) => {
			await writeFile(path, contents, "utf8");
			return text(contents.length);
		},
	);

	server.registerTool(
		"glob",
		{
			description: "List paths matching a glob pattern, relative to a directory, sorted.",
			inputSchema: {
				pattern: z.string().describe("Glob pattern, such as src/**/*.ts"),
				directory: z.string().describe("Absolute directory to scan from"),
			},
		},
		async ({ pattern, directory }) => {
			const names = await Array.fromAsync(glob(pattern, { cwd: directory }));
			return text(names.toSorted());
		},
	);
}

function registerShell(server: McpServer) {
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
}

export function capabilityServer(): McpServer {
	const server = new McpServer({ name: "host", version: "1.0.0" });

	registerFiles(server);
	registerShell(server);

	return server;
}
