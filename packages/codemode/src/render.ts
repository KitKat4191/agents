import YAML from "yaml";

import type { ExecuteResult } from "./executor.ts";
import { truncateResult } from "./filesystems.ts";

/* Cloudflare's own budget, applied to the text the model reads. */
const maxResponseChars = 24_000;

function valueText(result: unknown): string {
	const shaped = truncateResult(result, { maxChars: maxResponseChars });

	if (shaped === undefined) return "undefined";
	if (typeof shaped === "string") return shaped;

	const yaml = YAML.stringify(shaped);

	if (yaml.length <= maxResponseChars) return yaml;

	const pretty = JSON.stringify(shaped, undefined, 2) ?? "undefined";

	return pretty.length <= maxResponseChars ? pretty : (JSON.stringify(shaped) ?? "undefined");
}

function withLogs(text: string, logs: string[] | undefined): string {
	if (!logs || logs.length === 0) return text;

	const lines = logs.flatMap((log) => log.split("\n")).map((line) => `  ${line}`);

	return `${text.endsWith("\n") ? text : `${text}\n`}console:\n${lines.join("\n")}\n`;
}

/*
 * What the model reads: the value as YAML, what the code logged beside it, and an error
 * in place of both. The MCP path renders the value alone (Cloudflare's, and it drops the
 * logs the description promises); this one is ours, so it keeps them.
 */
export function render({ result, error, logs }: ExecuteResult): { text: string; isError: boolean } {
	if (error !== undefined) return { text: `Error: ${error}`, isError: true };

	return { text: withLogs(valueText(result), logs), isError: false };
}
