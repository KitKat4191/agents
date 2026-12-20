import { atom, read, update } from "claude-code";
import type { ClientKeyEvent, EngineInterface, ModelEffort, ModelUsage, Register } from "claude-code";

import type { Ambiguity, Extracted, Rating, Rewrite } from "../types";
import { REWRITE } from "./prompts.ts";
import { EXTRACTED, parse } from "./schema.ts";
import { NOTHING_EXTRACTED, applyPicks, continueWith, extractPrompt, findsSomethingNew, markup, partialMarkup, recall, remember } from "./stages.ts";
import type { MarkupSegment } from "./stages.ts";

const MIN_LENGTH = 12;
const STAGE_TIMEOUT_MS = 30_000;
const PAUSE_MS = 500;
const CACHED_REWRITES = 32;

type Stage = { ms: number; usage: ModelUsage; model?: string; effort?: ModelEffort };
type Stages = { references?: Stage; rewrite: Stage };
type Timed = Rewrite & { stages: Stages };
type Taken = { id: string; rewrite: string };
type Rewritten = Taken & { question: Ambiguity | null };
type Draft = {
	extraction?: Extracted;
	isRefreshing: boolean;
	picks: Map<string, string | null>;
	previous?: { prompt: string; rewrite: string };
	stop: AbortController;
};

const suggestion = atom({ plugin: "better-prompt", key: "suggestion" } as const, null);

let typingGeneration = 0;
let running: AbortController | undefined;
let taken: Taken | undefined;
const recentRewrites = new Map<string, Rewritten>();
let draft = startDraft();

function startDraft(): Draft {
	return { isRefreshing: false, picks: new Map(), stop: new AbortController() };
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

	on("prompt.submit", async ($, e, next) => {
		const accepted = taken;
		taken = undefined;
		typingGeneration++;
		running?.abort();
		draft.stop.abort();
		draft = startDraft();
		await update($, suggestion, () => null);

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
		const answer = (phrase: string, reading: string | null) => async () => {
			if (isReady) await answerQuestion($, phrase, reading);
		};
		const row = (
			<Box gap="sm">
				{changeMarkup(Text, segments, !isReady)}
				<Button key="accept" label="Accept ↑" dimColor={!isReady} onPress={accept} />
			</Box>
		);
		if (offered.question === null) return row;

		const { phrase, readings } = offered.question;

		return (
			<Box flexDirection="column" gap="sm">
				{row}
				<Box gap="sm">
					<Text dimColor>{`"${phrase}" means:`}</Text>
					{readings.map((reading) => (
						<Button key={`reading-${reading}`} label={reading} dimColor={!isReady} onPress={answer(phrase, reading)} />
					))}
					<Button key="skip" label="Leave it" dimColor onPress={answer(phrase, null)} />
				</Box>
			</Box>
		);
	});
};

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
	const showPartial = async (partial: string, question: Ambiguity | null) => {
		if (generation !== typingGeneration) return;
		await update($, suggestion, (shown) => ({
			isComplete: false as const,
			isStale: false,
			typed,
			rewrite: partial,
			question,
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

async function offer($: EngineInterface, generation: number, typed: string, rewritten: Rewritten): Promise<void> {
	if (generation !== typingGeneration) return;
	if ((await $.prompt.read()).text !== typed) return;
	const isNoChange = rewritten.rewrite.trim() === typed.trim() && rewritten.question === null;
	await update($, suggestion, () =>
		isNoChange
			? null
			: {
					isComplete: true as const,
					isStale: false,
					id: rewritten.id,
					typed,
					rewrite: rewritten.rewrite,
					question: rewritten.question,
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

async function answerQuestion($: EngineInterface, phrase: string, reading: string | null): Promise<void> {
	draft.picks.set(phrase, reading);
	const typed = (await $.prompt.read()).text;
	recentRewrites.delete(typed);
	if (reading === null) {
		await update($, suggestion, (shown) => (shown === null ? null : { ...shown, question: null }));

		return;
	}

	const generation = ++typingGeneration;
	running?.abort();
	await update($, suggestion, (shown) => (shown === null ? null : { ...shown, isStale: true, question: null }));
	void suggestAfterPause($, generation);
}

async function rewriteAndRecord(
	$: EngineInterface,
	prompt: string,
	signal: AbortSignal,
	onPartial: (partial: string, question: Ambiguity | null) => Promise<void>,
): Promise<Rewritten | undefined> {
	$.ui.status("Rewriting prompt…");
	const result = await rewrite($, prompt, signal, onPartial).catch((error: unknown) => {
		$.ui.log(`Rewrite failed (${String(error)})`);

		return undefined;
	});
	$.ui.status(undefined);

	if (result === undefined) return undefined;

	const { references, question, text, stages } = result;
	$.ui.log(`Rewrite: ${text}`, { to: "debug" });
	const record: Timed = {
		id: `${await $.session.id()}-${await $.clock.now()}`,
		at: new Date(await $.clock.now()).toISOString(),
		prompt,
		references,
		rewrite: text,
		stages,
	};
	await save($, record).catch((error: unknown) => $.ui.log(`Rewrite not saved (${String(error)})`));

	return { id: record.id, rewrite: text, question };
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
): Promise<{ references: Extracted; stage?: Stage } | undefined> {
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

	const parsed = extracted.isAnswered ? parse(EXTRACTED, extracted.text) : undefined;
	if (extracted.isAnswered && parsed === undefined) {
		$.ui.log(`Extract unreadable: ${extracted.text}`, { to: "debug" });
	}

	return { references: parsed ?? NOTHING_EXTRACTED, stage };
}

async function rewrite(
	$: EngineInterface,
	text: string,
	signal: AbortSignal,
	onPartial: (partial: string, question: Ambiguity | null) => Promise<void>,
): Promise<{ references: Extracted; question: Ambiguity | null; text: string; stages: Stages } | undefined> {
	const current = draft;
	let referencesStage: Stage | undefined;
	let extraction = current.extraction;
	if (extraction === undefined) {
		const fresh = await extract($, text, signal);
		if (fresh === undefined) return undefined;
		({ references: extraction, stage: referencesStage } = fresh);
		current.extraction = extraction;
	} else if (!current.isRefreshing) {
		current.isRefreshing = true;
		const used = extraction;
		void extract($, text, current.stop.signal)
			.then(async (fresh) => {
				if (fresh === undefined) return;
				current.extraction = fresh.references;
				if (findsSomethingNew(used, fresh.references)) await resuggest($, text);
			})
			.catch(() => {})
			.finally(() => {
				current.isRefreshing = false;
			});
	}

	const references = applyPicks(extraction, current.picks);
	const question = references.ambiguities.find((ambiguity) => !current.picks.has(ambiguity.phrase)) ?? null;
	$.ui.log(`Extract: ${JSON.stringify(references)}`, { to: "debug" });

	const previous = current.previous?.prompt === text ? undefined : current.previous;
	const completedAt = await $.clock.now();
	const stream = $.model.stream({
		model: await $.session.model(),
		system: REWRITE,
		prompt: JSON.stringify({ prompt: text, references, ...(previous === undefined ? {} : { previous }) }),
		effort: "low",
		timeoutMs: STAGE_TIMEOUT_MS,
	}, { signal });
	let shown = "";
	for await (const { text: piece } of stream) {
		shown += piece;
		await onPartial(shown.trimStart(), question);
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
		references,
		question,
		text: answer,
		stages: {
			references: referencesStage,
			rewrite: { ms: (await $.clock.now()) - completedAt, usage: rewritten.usage, model: rewritten.model, effort: rewritten.effort },
		},
	};
}
