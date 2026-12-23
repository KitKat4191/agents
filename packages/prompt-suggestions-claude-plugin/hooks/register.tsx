import { atom, read, update } from "claude-code";
import type { ClientKeyEvent, EngineInterface, ModelEffort, ModelUsage, Register } from "claude-code";

import type { Entity, Rating, Rewrite } from "../types";
import { REWRITE } from "./prompts.ts";
import { parseEntities } from "./schema.ts";
import { continueWith, extractPrompt, findsSomethingNew, markup, partialMarkup, recall, remember } from "./stages.ts";
import type { MarkupSegment } from "./stages.ts";

const MIN_LENGTH = 12;
const STAGE_TIMEOUT_MS = 30_000;
const PAUSE_MS = 500;
const CACHED_REWRITES = 32;

type Stage = { ms: number; usage: ModelUsage; model?: string; effort?: ModelEffort };
type Stages = { entities?: Stage; rewrite: Stage };
type Timed = Rewrite & { stages: Stages };
type Taken = { id: string; rewrite: string };
type Draft = {
	extraction?: { text: string; entities: Entity[] };
	refresh?: AbortController;
	previous?: { prompt: string; rewrite: string };
	stop: AbortController;
};

const suggestion = atom({ plugin: "prompt-suggestions", key: "suggestion" } as const, null);

let typingGeneration = 0;
let running: AbortController | undefined;
let taken: Taken | undefined;
const recentRewrites = new Map<string, Taken>();
let draft = startDraft();

function startDraft(): Draft {
	return { stop: new AbortController() };
}

export function isWorthSuggesting(draft: string): boolean {
	return draft.trim().length >= MIN_LENGTH && !draft.trimStart().startsWith("/");
}

export function isAcceptKey(edit: { key?: ClientKeyEvent; text: string; cursor: number }): boolean {
	const { key } = edit;
	if (key === undefined || key.shift || key.ctrl || key.meta) return false;

	return key.key === "tab" || ((key.key === "up" || key.key === "right") && edit.cursor === edit.text.length);
}

export function isTextChange(edit: { start: number; end: number; inputText: string }): boolean {
	return edit.inputText !== "" || edit.start !== edit.end;
}

export function isDraftSent(box: string, sent: string): boolean {
	return sent.includes(box.trim());
}

function isTyped(origin: { kind: string }): boolean {
	return origin.kind === "composer" || origin.kind === "bridge";
}

export const register: Register = (on) => {
	on("prompt.edit", async ($, e, next) => {
		const offered = await read($, suggestion);
		if (offered?.isComplete && !offered.isStale && isTyped(e.origin) && isAcceptKey(e)) {
			taken = { id: offered.id, rewrite: offered.rewrite };
			typingGeneration++;
			await update($, suggestion, () => null);

			return { text: offered.rewrite, cursor: offered.rewrite.length };
		}

		const result = await next(e);
		if (!isTextChange(e)) return result;

		const generation = ++typingGeneration;
		running?.abort();
		if (!isTyped(e.origin)) return result;

		await update($, suggestion, (shown) => (shown === null ? null : { ...shown, isStale: true }));
		void suggestAfterPause($, generation);

		return result;
	});

	on("prompt.change", async ($, e, next) => {
		await logBox($, { event: "prompt.change", origin: e.origin.kind, length: e.text.length });
		if (e.text === "") await endDraft($);

		return next(e);
	});

	on("prompt.submit", async ($, e, next) => {
		const box = (await $.prompt.read()).text;
		await logBox($, { event: "prompt.submit", origin: e.origin.kind, length: e.text.length, box: box.length });
		const accepted = taken;
		taken = undefined;
		if (isDraftSent(box, e.text)) await endDraft($);

		if (accepted !== undefined && isTyped(e.origin)) {
			const isUnchanged = e.text.trim() === accepted.rewrite.trim();
			await rateRewrite($, accepted.id, isUnchanged ? "good" : "bad", isUnchanged ? undefined : e.text).catch(() => {});
		}

		return next(e);
	});

	on("ui.render", { component: "AbovePrompt" }, async ($, e, next) => {
		if (e.props.hasSurvey) return next(e);

		const offered = await read($, suggestion);
		if (offered === null) return next(e);

		const { Box, Button, Text } = $.ui.resolve(e);
		const isReady = offered.isComplete && !offered.isStale;
		const segments = offered.isComplete
			? markup(offered.typed, offered.rewrite)
			: offered.earlier === null
				? partialMarkup(offered.typed, offered.rewrite)
				: markup(offered.typed, continueWith(offered.rewrite, offered.earlier));
		const accept = async () => {
			if (!offered.isComplete || offered.isStale) return;
			const filled = await $.prompt.fill({ text: offered.rewrite, mode: "replace" });
			if (!filled.isFilled) return;
			taken = { id: offered.id, rewrite: offered.rewrite };
			typingGeneration++;
			await update($, suggestion, () => null);
		};

		return (
			<Box gap="sm">
				{changeMarkup(Text, segments, !isReady)}
				<Button key="accept" label="Accept ↑" dimColor={!isReady} onPress={accept} />
			</Box>
		);
	});
};

async function endDraft($: EngineInterface): Promise<void> {
	typingGeneration++;
	running?.abort();
	draft.stop.abort();
	draft = startDraft();
	await update($, suggestion, () => null);
}

async function logBox($: EngineInterface, entry: Record<string, unknown>): Promise<void> {
	const { CLAUDE_PLUGIN_DATA: dataDir } = await $.process.hookEnv();
	if (dataDir === undefined) return;
	const path = `${dataDir}/box.jsonl`;
	const earlier = await $.fs.read(path).catch(() => "");
	const line = JSON.stringify({ at: new Date(await $.clock.now()).toISOString(), ...entry });
	await $.fs.write(path, `${earlier}${line}\n`).catch(() => {});
}

function changeMarkup(
	Text: ReturnType<EngineInterface["ui"]["resolve"]>["Text"],
	segments: MarkupSegment[],
	isDim: boolean,
) {
	return (
		<Text dimColor={isDim}>
			{segments.flatMap((segment, index) => [
				segment.gap,
				...(segment.kind === "same"
					? [<Text key={`same-${index}`} dimColor={isDim}>{segment.text}</Text>]
					: [
							segment.removed === "" ? "" : (
								<Text key={`removed-${index}`} color="error" strikethrough dimColor={isDim}>
									{segment.removed}
								</Text>
							),
							segment.removed !== "" && segment.added !== "" ? " " : "",
							segment.added === "" ? "" : (
								<Text key={`added-${index}`} backgroundColor="diffAddedDimmed" dimColor={isDim}>
									{segment.added}
								</Text>
							),
						]),
			].filter((part) => part !== ""))}
		</Text>
	);
}

async function suggestAfterPause($: EngineInterface, generation: number): Promise<void> {
	const draft = (await $.prompt.read()).text;
	const cached = recall(recentRewrites, draft);
	if (cached !== undefined) return offer($, generation, draft, cached);

	await $.clock.sleep(PAUSE_MS);
	if (generation !== typingGeneration) return;

	const typed = (await $.prompt.read()).text;
	if (!isWorthSuggesting(typed)) {
		await update($, suggestion, () => null);

		return;
	}

	const run = new AbortController();
	running = run;
	const showPartial = async (partial: string) => {
		if (generation !== typingGeneration) return;
		await update($, suggestion, (shown) => ({
			isComplete: false as const,
			isStale: false,
			typed,
			rewrite: partial,
			run: generation,
			earlier:
				shown === null ? null
				: shown.isComplete ? shown.rewrite
				: shown.run === generation ? shown.earlier
				: (shown.earlier ?? shown.rewrite),
		}));
	};
	const rewritten = recall(recentRewrites, typed) ?? (await rewriteAndRecord($, typed, run.signal, showPartial));
	if (rewritten === undefined) {
		if (generation === typingGeneration) await update($, suggestion, () => null);

		return;
	}
	remember(recentRewrites, typed, rewritten, CACHED_REWRITES);
	await offer($, generation, typed, rewritten);
}

async function offer($: EngineInterface, generation: number, typed: string, rewritten: Taken): Promise<void> {
	if (generation !== typingGeneration) return;
	if ((await $.prompt.read()).text !== typed) return;
	const isNoChange = rewritten.rewrite.trim() === typed.trim();
	await update($, suggestion, () =>
		isNoChange
			? null
			: {
					isComplete: true as const,
					isStale: false,
					id: rewritten.id,
					typed,
					rewrite: rewritten.rewrite,
				},
	);
}

async function resuggest($: EngineInterface, typed: string): Promise<void> {
	if ((await $.prompt.read()).text !== typed) return;
	recentRewrites.delete(typed);
	const generation = ++typingGeneration;
	running?.abort();
	await update($, suggestion, (shown) => (shown === null ? null : { ...shown, isStale: true }));
	void suggestAfterPause($, generation);
}

async function rewriteAndRecord(
	$: EngineInterface,
	prompt: string,
	signal: AbortSignal,
	onPartial: (partial: string) => Promise<void>,
): Promise<Taken | undefined> {
	$.ui.status("Rewriting prompt…");
	const result = await rewrite($, prompt, signal, onPartial).catch((error: unknown) => {
		$.ui.log(`Rewrite failed (${String(error)})`);

		return undefined;
	});
	$.ui.status(undefined);

	if (result === undefined) return undefined;

	const { entities, text, stages } = result;
	$.ui.log(`Rewrite: ${text}`, { to: "debug" });
	const record: Timed = {
		id: `${await $.session.id()}-${await $.clock.now()}`,
		at: new Date(await $.clock.now()).toISOString(),
		prompt,
		entities,
		rewrite: text,
		stages,
	};
	await save($, record).catch((error: unknown) => $.ui.log(`Rewrite not saved (${String(error)})`));

	return { id: record.id, rewrite: text };
}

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

async function rateRewrite($: EngineInterface, id: string, rating: Rating, sent?: string): Promise<void> {
	const path = await recordPath($, id);
	const record = JSON.parse(await $.fs.read(path)) as Rewrite;
	await save($, { ...record, rating, ...(sent === undefined ? {} : { sent }) });
}

async function extract(
	$: EngineInterface,
	text: string,
	signal: AbortSignal,
): Promise<{ entities: Entity[]; stage?: Stage } | undefined> {
	const stop = new AbortController();
	signal.addEventListener("abort", () => stop.abort());
	void $.clock.sleep(STAGE_TIMEOUT_MS, { signal: stop.signal }).then(
		() => stop.abort(),
		() => {},
	);
	const forkedAt = await $.clock.now();
	const extracted = await $.model.fork({ prompt: extractPrompt(text), effort: "low" }, { signal: stop.signal });
	stop.abort();
	if (signal.aborted) return undefined;

	const stage =
		"usage" in extracted
			? { ms: (await $.clock.now()) - forkedAt, usage: extracted.usage, effort: extracted.effort }
			: undefined;
	if (!extracted.isAnswered && extracted.reason !== "nothing-to-fork") {
		$.ui.log(`References skipped (${extracted.reason})`);
	}

	const parsed = extracted.isAnswered ? parseEntities(extracted.text) : undefined;
	if (extracted.isAnswered && parsed === undefined) {
		$.ui.log(`Extract unreadable: ${extracted.text}`, { to: "debug" });
	}

	return { entities: parsed ?? [], stage };
}

async function rewrite(
	$: EngineInterface,
	text: string,
	signal: AbortSignal,
	onPartial: (partial: string) => Promise<void>,
): Promise<{ entities: Entity[]; text: string; stages: Stages } | undefined> {
	const current = draft;
	let entitiesStage: Stage | undefined;
	let extraction = current.extraction;
	if (extraction === undefined) {
		const fresh = await extract($, text, signal);
		if (fresh === undefined) return undefined;
		entitiesStage = fresh.stage;
		extraction = { text, entities: fresh.entities };
		current.extraction = extraction;
	} else if (extraction.text !== text) {
		current.refresh?.abort();
		const refresh = new AbortController();
		current.refresh = refresh;
		current.stop.signal.addEventListener("abort", () => refresh.abort());
		const used = extraction.entities;
		void extract($, text, refresh.signal)
			.then(async (fresh) => {
				if (fresh === undefined || refresh.signal.aborted) return;
				current.extraction = { text, entities: fresh.entities };
				if (findsSomethingNew(used, fresh.entities)) await resuggest($, text);
			})
			.catch(() => {});
	}

	const entities = extraction.entities;
	$.ui.log(`Extract: ${JSON.stringify(entities)}`, { to: "debug" });

	const previous = current.previous?.prompt === text ? undefined : current.previous;
	const completedAt = await $.clock.now();
	const stream = $.model.stream({
		model: await $.session.model(),
		system: REWRITE,
		prompt: JSON.stringify({ prompt: text, entities, ...(previous === undefined ? {} : { previous }) }),
		effort: "low",
		timeoutMs: STAGE_TIMEOUT_MS,
	}, { signal });
	let shown = "";
	for await (const { text: piece } of stream) {
		shown += piece;
		await onPartial(shown.trimStart());
	}
	const rewritten = await stream.result;
	if (signal.aborted) return undefined;

	if (!rewritten.isAnswered) {
		$.ui.log(`No rewrite (${rewritten.reason})`);

		return undefined;
	}

	const answer = rewritten.text.trim();
	if (answer === "") {
		$.ui.log("No rewrite (empty reply)");

		return undefined;
	}

	current.previous = { prompt: text, rewrite: answer };

	return {
		entities,
		text: answer,
		stages: {
			entities: entitiesStage,
			rewrite: { ms: (await $.clock.now()) - completedAt, usage: rewritten.usage, model: rewritten.model, effort: rewritten.effort },
		},
	};
}
