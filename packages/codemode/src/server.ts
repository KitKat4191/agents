import { codeMcpServer } from "@cloudflare/codemode/mcp";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { readFile } from "node:fs/promises";

import YAML from "yaml";
import { z } from "zod";

import { capabilityServer } from "./capabilities.ts";
import { description } from "./describe.ts";
import type { Sandbox } from "./executor.ts";

interface ToolResult {
	content?: { type: string; text?: string }[];
}

type Handler = (...args: never[]) => Promise<ToolResult>;

interface RegisteredTool {
	handler: Handler;
	update: (patch: { _meta?: Record<string, unknown>; callback?: Handler }) => void;
}

interface Registry {
	_registeredTools: Record<string, RegisteredTool | undefined>;
}

/* Matches the budget codemode's own responseText() applies before this sees the text. */
const maxResponseChars = 24_000;

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

/*
 * A structured result arrives as pretty JSON while a string arrives bare, so the only way to
 * tell them apart afterwards is whether the text is exactly what JSON.stringify would produce.
 * A .json file read through readFile is a string and must survive untouched; its trailing
 * newline is what keeps it from matching.
 */
function asYaml(text: string): string {
	const value = parseJson(text);

	if (typeof value !== "object" || !value) return text;
	if (JSON.stringify(value, undefined, 2) !== text) return text;

	const encoded = YAML.stringify(value);

	return encoded.length <= maxResponseChars ? encoded : text;
}

/* Probe for how Claude Code renders an MCP image content part. Remove when answered. */
function registerImageProbe(server: McpServer) {
	server.registerTool(
		"image",
		{
			description: "Return a PNG so an image content part can be seen rendered.",
			inputSchema: {
				path: z.string().describe("Absolute path to an image file"),
				mimeType: z.string().optional().describe("Defaults to image/png"),
			},
		},
		async ({ path: file, mimeType }) => {
			const bytes = await readFile(file);
			const data = bytes.toString("base64");

			return {
				content: [
					{
						type: "text" as const,
						text: `${bytes.length} bytes on disk, ${data.length} base64 chars`,
					},
					{
						type: "image" as const,
						data,
						mimeType: mimeType ?? "image/png",
					},
				],
			};
		},
	);
}

export async function codeServer(executor: Sandbox): Promise<McpServer> {
	const server = await codeMcpServer({ server: capabilityServer(), executor, description });
	const tool = (server as unknown as Registry)._registeredTools.code;

	if (!tool) return server;

	const inner = tool.handler;

	tool.update({
		// Claude Code defers MCP tools behind tool search unless a tool marks itself always-loaded.
		// <https://code.claude.com/docs/en/mcp>
		_meta: { "anthropic/alwaysLoad": true },
		callback: async (...args) => {
			const result = await inner(...args);

			return {
				...result,
				content: result.content?.map((part) =>
					part.type === "text" && part.text !== undefined
						? { ...part, text: asYaml(part.text) }
						: part,
				),
			};
		},
	});

	registerImageProbe(server);

	return server;
}
