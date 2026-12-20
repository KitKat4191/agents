import { atom, read, update } from "claude-code";
import type {
	EngineInterface,
	ModelEffort,
	ModelUsage,
	PromptSubmitInput,
	Register,
} from "claude-code";

import type { Rating, Rewrite } from "../types";
import { EXTRACT, REWRITE } from "./prompts";

const MODES = ["context", "replace", "off"] as const;
type Mode = (typeof MODES)[number];

const MIN_LENGTH = 12;
const STAGE_TIMEOUT_MS = 30_000;
const MAX_QUESTIONS = 1;
const AMBIGUOUS_LINE = /^\s*(?:-\s*)?ambiguous:\s*"(.+?)"\s*→\s*(.+?)\s*$/;

type Stage = { ms: number; usage: ModelUsage; model?: string; effort?: ModelEffort };
type Stages = { references?: Stage; rewrite: Stage };
type Timed = Rewrite & { stages: Stages };

export type Ambiguity = { line: string; phrase: string; readings: string[] };

const unrated = atom({ plugin: "prompt-rewriter", key: "unrated" } as const, null);

export function isWorthRewriting(e: PromptSubmitInput): boolean {
	const isTyped = e.origin.kind === "composer" || e.origin.kind === "bridge";

	return isTyped && !e.command && !e.isMeta && e.text.trim().length >= MIN_LENGTH;
}

export function extractPrompt(text: string): string {
	return `${EXTRACT}\n\n<newest-message>\n${text}\n</newest-message>`;
}

export function rewritePrompt(text: string, references: string): string {
	return `${REWRITE}\n\n<references>\n${references}\n</references>\n\n<prompt>\n${text}\n</prompt>`;
}

export function ambiguitiesIn(references: string): Ambiguity[] {
	return references.split("\n").flatMap((line) => {
		const [, phrase, readingList] = AMBIGUOUS_LINE.exec(line) ?? [];
		if (phrase === undefined || readingList === undefined) return [];
		const readings = readingList
			.split("|")
			.map((reading) => reading.trim())
			.filter((reading) => reading !== "");

		return readings.length >= 2 ? [{ line, phrase, readings: readings.slice(0, 4) }] : [];
	});
}

export function settle(references: string, ambiguity: Ambiguity, reading: string): string {
	return references.replace(
		ambiguity.line,
		`- "${ambiguity.phrase}" → ${reading} (the author's choice)`,
	);
}

function parseMode(value: unknown): Mode {
	return MODES.find((mode) => mode === value) ?? "context";
}

export const register: Register = (on) => {
	on("session.start", async ($, e, next) => {
		await $.command.register({
			name: "rewriter",
			description: "Prompt rewriter: context (default), replace or off",
		});

		return next(e);
	});

	on("command.run", { command: "rewriter" }, async ($, e) => {
		const asked = e.args.trim();

		if (asked === "") {
			return { text: `Prompt rewriter: ${parseMode(await $.store.get("mode"))}` };
		}

		if (!MODES.some((mode) => mode === asked)) {
			return { text: `Unknown mode "${asked}": use ${MODES.join(", ")}` };
		}

		await $.store.set("mode", asked);

		return { text: `Prompt rewriter: ${asked}` };
	});

	on("prompt.submit", async ($, e, next) => {
		const mode = parseMode(await $.store.get("mode"));

		if (mode === "off" || !isWorthRewriting(e)) {
			return next(e);
		}

		$.ui.status("Rewriting prompt…");
		const result = await rewrite($, e.text).catch((error: unknown) => {
			$.ui.log(`Rewrite failed (${String(error)})`);

			return undefined;
		});
		$.ui.status(undefined);

		if (result === undefined) {
			return next(e);
		}

		const { references, text, stages } = result;
		$.ui.log(`Rewrite: ${text}`);
		const record: Timed = {
			id: `${await $.session.id()}-${await $.clock.now()}`,
			at: new Date(await $.clock.now()).toISOString(),
			prompt: e.text,
			references,
			rewrite: text,
			stages,
		};
		await save($, record).catch((error: unknown) =>
			$.ui.log(`Rewrite not saved (${String(error)})`),
		);
		await update($, unrated, () => ({ id: record.id, rewrite: text }));

		if (mode === "replace") {
			return next({ ...e, text });
		}

		const note = `The prompt above, rewritten for precision by the prompt-rewriter mod, with misheard words corrected and any reading the user picked settled. It is a reading of what they meant: where it asks for something their own words don't, their words win.\n\n${text}`;

		return next({ ...e, context: [...(e.context ?? []), note] });
	});

	on("ui.render", { component: "AbovePrompt" }, async ($, e, next) => {
		const shown = await read($, unrated);

		if (e.props.hasSurvey || shown === null) {
			return next(e);
		}

		const { Box, Button, Text } = $.ui.resolve(e);
		const rate = (rating: Rating | undefined) => async () => {
			await update($, unrated, () => null);
			if (rating !== undefined) await rateRewrite($, shown.id, rating);
		};

		return (
			<Box gap="sm">
				<Text dimColor>
					Rewrite: {shown.rewrite.length > 80 ? `${shown.rewrite.slice(0, 79)}…` : shown.rewrite}
				</Text>
				<Button key="good" label="Good" onPress={rate("good")} />
				<Button key="bad" label="Bad" onPress={rate("bad")} />
				<Button key="skip" label="Skip" onPress={rate(undefined)} />
			</Box>
		);
	});
};

async function recordPath($: EngineInterface, id: string): Promise<string> {
	const { CLAUDE_PLUGIN_DATA: dataDir } = await $.process.hookEnv();
	if (dataDir === undefined) throw new Error("no CLAUDE_PLUGIN_DATA");

	return `${dataDir}/rewrites/${id}.json`;
}

async function save($: EngineInterface, record: Rewrite): Promise<void> {
	const path = await recordPath($, record.id);
	await $.fs.write(`${path}.tmp`, `${JSON.stringify(record, null, 2)}\n`);
	await $.fs.rename(`${path}.tmp`, path);
}

async function rateRewrite($: EngineInterface, id: string, rating: Rating): Promise<void> {
	const path = await recordPath($, id);
	const record = JSON.parse(await $.fs.read(path)) as Rewrite;
	await save($, { ...record, rating });
}

async function rewrite(
	$: EngineInterface,
	text: string,
): Promise<{ references: string; text: string; stages: Stages } | undefined> {
	const stop = new AbortController();
	void $.clock.sleep(STAGE_TIMEOUT_MS, { signal: stop.signal }).then(
		() => stop.abort(),
		() => {},
	);
	const forkedAt = await $.clock.now();
	const extracted = await $.model.fork({ prompt: extractPrompt(text) }, { signal: stop.signal });
	stop.abort();
	const referencesStage =
		"usage" in extracted
			? { ms: (await $.clock.now()) - forkedAt, usage: extracted.usage, effort: extracted.effort }
			: undefined;

	if (!extracted.isAnswered && extracted.reason !== "nothing-to-fork") {
		$.ui.log(`References skipped (${extracted.reason})`);
	}

	let references = extracted.isAnswered ? extracted.text.trim() : "none";

	for (const ambiguity of ambiguitiesIn(references).slice(0, MAX_QUESTIONS)) {
		$.ui.status("Prompt rewriter: waiting for your pick…");
		const reading = await $.ui
			.ask(`What does "${ambiguity.phrase}" mean here?`, {
				options: ambiguity.readings,
				header: "Rewriter",
			})
			.catch(() => undefined);
		if (reading !== undefined && reading.trim() !== "") {
			references = settle(references, ambiguity, reading.trim());
		}
	}
	$.ui.status("Rewriting prompt…");
	$.ui.log(`References:\n${references}`, { to: "debug" });

	const completedAt = await $.clock.now();
	const rewritten = await $.model.complete({
		model: await $.session.model(),
		prompt: rewritePrompt(text, references),
		timeoutMs: STAGE_TIMEOUT_MS,
	});

	if (!rewritten.isAnswered || rewritten.text.trim() === "") {
		$.ui.log(
			`No rewrite (${rewritten.isAnswered ? "empty-reply" : rewritten.reason})`,
		);

		return undefined;
	}

	const rewriteStage = {
		ms: (await $.clock.now()) - completedAt,
		usage: rewritten.usage,
		model: rewritten.model,
		effort: rewritten.effort,
	};

	return {
		references,
		text: rewritten.text.trim(),
		stages: { references: referencesStage, rewrite: rewriteStage },
	};
}
