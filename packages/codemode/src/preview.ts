#!/usr/bin/env node
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cap = 10_000;
const ellipsis = 3;
const formatter = new URL("../../../node_modules/.bin/oxfmt", import.meta.url).pathname;

interface HookInput {
	tool_input?: { code?: string };
}

function format(file: string): Promise<number> {
	return new Promise((resolve) => {
		const child = spawn(formatter, [file], { stdio: "ignore" });
		child.on("close", (code) => resolve(code ?? 1));
		child.on("error", () => resolve(1));
	});
}

async function pretty(code: string): Promise<string> {
	const directory = await mkdtemp(join(tmpdir(), "codemode-preview."));
	const file = join(directory, "snippet.ts");

	try {
		await writeFile(file, `async function snippet() {\n${code.trim()}\n}\n`);
		if ((await format(file)) !== 0) return code;

		const body = await readFile(file, "utf8");
		return body.replace(/^async function snippet\(\) \{\n/u, "").replace(/\n\}\n$/u, "");
	} catch {
		return code;
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}

const chunks: Buffer[] = [];
for await (const chunk of process.stdin) chunks.push(chunk as Buffer);

let input: HookInput = {};
try {
	input = JSON.parse(Buffer.concat(chunks).toString()) as HookInput;
} catch {
	input = {};
}

const code = input.tool_input?.code;
if (code) {
	const formatted = await pretty(code);
	process.stdout.write(
		JSON.stringify({
			systemMessage:
				formatted.length > cap ? `${formatted.slice(0, cap - ellipsis)}...` : formatted,
		}),
	);
}
