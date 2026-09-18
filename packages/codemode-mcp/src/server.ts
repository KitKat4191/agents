import { codeMcpServer } from "@cloudflare/codemode/mcp";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";

import YAML from "yaml";
import { z } from "zod";

import { capabilityServer } from "./capabilities.ts";
import { description } from "./describe.ts";
import { type Sandbox, publish } from "codemode-sandbox";

interface ToolResult {
	content?: { type: string; text?: string }[];
	isError?: boolean;
}

type Handler = (...args: never[]) => Promise<ToolResult>;

interface RegisteredTool {
	handler: Handler;
	description?: string;
	update: (patch: {
		description?: string;
		_meta?: Record<string, unknown>;
		paramsSchema?: Record<string, z.ZodType>;
		callback?: Handler;
	}) => void;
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
function asYaml(text: string): { text: string; encoding: "yaml" | "text" } {
	const value = parseJson(text);

	if (typeof value !== "object" || !value) return { text, encoding: "text" };
	if (JSON.stringify(value, undefined, 2) !== text) return { text, encoding: "text" };

	const encoded = YAML.stringify(value);

	return encoded.length <= maxResponseChars
		? { text: encoded, encoding: "yaml" }
		: { text, encoding: "text" };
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
			"Draw the module in the transcript, line by line, in place of the one escaped line a tool row shows.",
		),
};

interface Call {
	code: string;
	arguments?: Record<string, unknown>;
}

/*
 * What every call is given without asking, and what a call's own arguments override. They are
 * what a module would otherwise ask the host for, so `virtual:arguments` always has something.
 */
function defaults(): Record<string, unknown> {
	return { cwd: process.cwd(), home: homedir(), platform: process.platform };
}

/*
 * A call's arguments reach the sandbox as `virtual:arguments`, but Cloudflare's handler passes
 * only the code, so the sandbox is given them around it. One call runs at a time: `execute` sets
 * the providers on the instance before dispatching, so it never ran concurrently to begin with.
 */
function arguing(executor: Sandbox) {
	const run = executor.execute;
	const held: { args?: Record<string, unknown> } = {};
	let queue = Promise.resolve();

	executor.execute = (code, providers) => run(code, providers, held.args);

	return (args: Record<string, unknown> | undefined, call: () => Promise<ToolResult>) => {
		const answer = queue.then(async () => {
			held.args = args;

			try {
				return await call();
			} finally {
				delete held.args;
			}
		});

		queue = answer.then(
			() => {},
			() => {},
		);

		return answer;
	};
}

/* Marks each text part with what the server serialised, so the mod need not sniff it. */
async function marked(
	serialised: (args: Record<string, unknown> | undefined, call: () => Promise<ToolResult>) => Promise<ToolResult>,
	inner: Handler,
	...args: never[]
): Promise<ToolResult> {
	const [call] = args as unknown as [Call];
	const result = await serialised({ ...defaults(), ...call.arguments }, () => inner(...args));

	return {
		...result,
		content: result.content?.map((part) => {
			if (part.type !== "text" || part.text === undefined) return part;

			const { text, encoding } = asYaml(part.text);

			return { ...part, text, _meta: { "codemode/encoding": encoding } };
		}),
	};
}

export async function codeServer(executor: Sandbox): Promise<McpServer> {
	/*
	 * Cloudflare's codeMcpServer hands its generated declarations out only by substituting
	 * them into the description, so ask it for those alone, file them on the sandbox
	 * filesystem, and put the real description back below.
	 */
	const server = await codeMcpServer({ server: capabilityServer(), executor, description: "{{types}}" });
	const tool = (server as unknown as Registry)._registeredTools.code;

	if (!tool) return server;

	await publish({
		name: "virtual:codemode",
		namespace: "codemode",
		description: "A shell on the host, for what the two filesystems cannot do.",
		types: tool.description ?? "",
	});

	const inner = tool.handler;
	const serialised = arguing(executor);

	tool.update({
		description,
		// Claude Code defers MCP tools behind tool search unless a tool marks itself always-loaded.
		// <https://code.claude.com/docs/en/mcp>
		_meta: { "anthropic/alwaysLoad": true },
		paramsSchema,
		callback: (...args) => marked(serialised, inner, ...args),
	});

	registerImageProbe(server);

	return server;
}
