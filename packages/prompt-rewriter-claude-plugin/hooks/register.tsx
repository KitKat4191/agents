import { atom, read, update } from "claude-code";
import type {
	EngineInterface,
	ModelEffort,
	ModelUsage,
	PromptSubmitInput,
	Register,
} from "claude-code";

import type { Extracted, Rating, Rewrite, Unrated } from "../types";
import {
	NOTHING_EXTRACTED,
	diffDecorations,
	markup,
	extractPrompt,
	settle,
	wordDiff,
} from "./stages";
import { REWRITE } from "./prompts.ts";
import { EXTRACTED, REWRITTEN, parse } from "./schema.ts";

const MODES = ["context", "replace", "fill", "paint", "band", "resubmit", "pause", "ask", "key", "off"] as const;
type Mode = (typeof MODES)[number];

const MIN_LENGTH = 12;
const STAGE_TIMEOUT_MS = 30_000;
const MAX_QUESTIONS = 1;
const REVIEW_TIMEOUT_MS = 120_000;
const PAUSE_MS = 2_000;

type Stage = { ms: number; usage: ModelUsage; model?: string; effort?: ModelEffort };
type Stages = { references?: Stage; rewrite: Stage };
type Timed = Rewrite & { stages: Stages };

const unrated = atom({ plugin: "prompt-rewriter", key: "unrated" } as const, null);
const awaitingReview = atom({ plugin: "prompt-rewriter", key: "awaitingReview" } as const, false);
const underReview = atom({ plugin: "prompt-rewriter", key: "underReview" } as const, null);
const annotations = atom({ plugin: "prompt-rewriter", key: "annotations" } as const, {});
const suggestion = atom({ plugin: "prompt-rewriter", key: "suggestion" } as const, null);
const sentAs = atom({ plugin: "prompt-rewriter", key: "sentAs" } as const, {});
const MAX_ANNOTATIONS = 50;

type Choice = { kind: "send"; text: string } | { kind: "unanswered" };
type Rewritten = { id: string; text: string };

let decide: ((choice: Choice) => void) | undefined;
let draft: string | undefined;
let resubmitting: { id: string; rewrite: string } | undefined;
let typingGeneration = 0;
let used: Unrated | undefined;

const NOTE_PREFIX =
	"The prompt above, rewritten for precision by the prompt-rewriter mod, with misheard words corrected and any reading the user picked settled. It is a reading of what they meant: where it asks for something their own words don't, their words win.";

export function isWorthRewriting(e: PromptSubmitInput): boolean {
	return isTyped(e.origin) && !e.command && !e.isMeta && e.text.trim().length >= MIN_LENGTH;
}

function isTyped(origin: { kind: string }): boolean {
	return origin.kind === "composer" || origin.kind === "bridge";
}

function parseMode(value: unknown): Mode {
	return MODES.find((mode) => mode === value) ?? "context";
}

export const register: Register = (on) => {
	on("session.start", async ($, e, next) => {
		await $.command.register({
			name: "rewriter",
			description:
				"Prompt rewriter: context (default), replace, fill, paint, band, resubmit, pause, ask, key or off; debug and annotate toggle",
		});

		return next(e);
	});

	on("command.run", { command: "rewriter" }, async ($, e) => {
		const asked = e.args.trim();

		if (asked === "") {
			const mode = parseMode(await $.store.get("mode"));
			const debug = (await $.store.get("debug")) === true ? "on" : "off";
			const annotate = (await $.store.get("annotate")) === true ? "on" : "off";

			return { text: `mode ${mode}, debug ${debug}, annotate ${annotate}` };
		}

		if (asked === "debug" || asked === "annotate") {
			const isOn = (await $.store.get(asked)) !== true;
			await $.store.set(asked, isOn);

			return { text: `${asked} ${isOn ? "on" : "off"}` };
		}

		if (!MODES.some((mode) => mode === asked)) {
			return { text: `Unknown option "${asked}": use ${MODES.join(", ")}, debug or annotate` };
		}

		await $.store.set("mode", asked);

		return { text: `mode ${asked}` };
	});

	on("prompt.submit", async ($, e, next) => {
		const mode = parseMode(await $.store.get("mode"));
		if (isTyped(e.origin) && !e.command && (await read($, awaitingReview))) {
			await update($, awaitingReview, () => false);

			return next(e);
		}

		if (mode === "pause") {
			const taken = used;
			used = undefined;
			typingGeneration++;
			await update($, suggestion, () => null);
			if (taken !== undefined && isTyped(e.origin)) {
				const isUnchanged = e.text.trim() === taken.rewrite.trim();
				await rateRewrite($, taken.id, isUnchanged ? "good" : "bad", isUnchanged ? undefined : e.text).catch(() => {});
			}

			return next(e);
		}

		if (mode === "off" || !isWorthRewriting(e)) {
			return next(e);
		}

		const rewritten = await rewriteAndRecord($, e.text);

		if (rewritten === undefined) {
			return next(e);
		}

		const { text } = rewritten;
		const withNote = () => next({ ...e, context: [...(e.context ?? []), `${NOTE_PREFIX}\n\n${text}`] });

		switch (mode) {
			case "replace":
				return next({ ...e, text });

			case "fill":
			case "paint": {
				if (await putInBox($, e.text, text, mode === "paint")) {
					return { drop: "Rewrite is in the prompt box: edit it, or press Enter to send it" };
				}

				return withNote();
			}

			case "resubmit": {
				await update($, unrated, () => null);
				resubmitting = { id: rewritten.id, rewrite: text };
				draft = undefined;
				await update($, underReview, () => ({ typed: e.text, rewrite: text }));

				return { drop: "Review the rewrite above the prompt box, then send it" };
			}

			case "band": {
				await update($, unrated, () => null);
				const choice = await awaitChoice($, e.text, text);

				switch (choice.kind) {
					case "send": {
						const isUnchanged = choice.text.trim() === text.trim();
						await rateRewrite($, rewritten.id, isUnchanged ? "good" : "bad", isUnchanged ? undefined : choice.text).catch(
							() => {},
						);

						await update($, sentAs, (sent) =>
							Object.fromEntries([...Object.entries(sent), [e.text, choice.text] as const].slice(-MAX_ANNOTATIONS)),
						);

						return next({ ...e, text: choice.text });
					}
					case "unanswered":
						return withNote();
				}
			}

			case "ask": {
				const answer = await $.ui
					.ask(`Send this instead? “${text}”`, {
						options: ["Send rewrite", "Send as typed"],
						header: "Rewriter",
					})
					.catch(() => undefined);
				if (answer === "Send rewrite" || answer === "Send as typed") {
					await rateRewrite($, rewritten.id, answer === "Send rewrite" ? "good" : "bad").catch(() => {});
				}
				if (answer === "Send rewrite") return next({ ...e, text });
				if (answer === "Send as typed") return next(e);
				if (answer !== undefined && answer.trim() !== "") return next({ ...e, text: answer.trim() });

				return withNote();
			}

			case "context":
			case "key":
				await update($, unrated, () => ({ id: rewritten.id, rewrite: text }));

				return withNote();
		}
	});

	on("ui.key", { component: "Prompt", key: "return" }, async ($, e, next) => {
		if (e.action !== "chat:submit" || e.shift || e.meta || e.ctrl) return next(e);
		if (parseMode(await $.store.get("mode")) !== "key") return next(e);

		const box = await $.prompt.read();
		if (box.text.trim().length < MIN_LENGTH || box.text.trimStart().startsWith("/")) return next(e);
		if (await read($, awaitingReview)) return next(e);

		void reviewDraft($, box.text);

		return {};
	});

	on("ui.render", { component: "UserMessage" }, async ($, e, next) => {
		if (!isTyped(e.props.origin)) return next(e);

		const sent = (await read($, sentAs))[e.props.text];
		if ((await $.store.get("debug")) === true) {
			$.ui.log(`UserMessage asked (${e.surface}): "${e.props.text.slice(0, 40)}"${sent === undefined ? "" : ", swapping in what was sent"}`);
		}
		if (sent !== undefined) return next({ ...e, props: { ...e.props, text: sent } });

		const rewrite = (await read($, annotations))[e.props.text];
		if (rewrite === undefined || (await $.store.get("annotate")) !== true) return next(e);

		const { Box, Text } = $.ui.resolve(e);

		return (
			<Box flexDirection="column">
				{{ type: "engine", ref: 0 }}
				<Text dimColor>{`↳ ${rewrite}`}</Text>
			</Box>
		);
	});

	on("prompt.edit", async ($, e, next) => {
		const result = await next(e);
		const generation = ++typingGeneration;
		if (!isTyped(e.origin) || parseMode(await $.store.get("mode")) !== "pause") return result;

		await update($, suggestion, () => null);
		void suggestAfterPause($, generation);

		return result;
	});

	on("ui.input", { element: "rewrite" }, async ($, e, next) => {
		const pending = resubmitting;
		if (e.kind !== "submit" || pending === undefined) return next(e);

		const result = await next(e);
		resubmitting = undefined;
		draft = undefined;
		await update($, underReview, () => null);
		const isUnchanged = e.value.trim() === pending.rewrite.trim();
		await rateRewrite($, pending.id, isUnchanged ? "good" : "bad", isUnchanged ? undefined : e.value).catch(() => {});
		void $.prompt.submit({ text: e.value, asUser: true });

		return result;
	});

	on("ui.render", { component: "AbovePrompt" }, async ($, e, next) => {
		if (e.props.hasSurvey) return next(e);

		const { Box, Button, Input, Text } = $.ui.resolve(e);
		const reviewing = await read($, underReview);

		if (reviewing !== null) {
			const send = (text: string) => decide?.({ kind: "send", text });

			return (
				<Box flexDirection="column">
					<Text dimColor>Rewrite</Text>
					<Input
						key="rewrite"
						value={draft ?? reviewing.rewrite}
						rows={Math.min(6, Math.max(2, Math.ceil(reviewing.rewrite.length / 70)))}
						submitLabel="send"
						autoFocus
						onInput={(value) => {
							draft = value;
						}}
						onSubmit={send}
					/>
					{changeMarkup(Text, reviewing.typed, reviewing.rewrite)}
				</Box>
			);
		}

		const offered = await read($, suggestion);
		if (offered !== null) {
			const take = async () => {
				const filled = await $.prompt.fill({ text: offered.rewrite, mode: "replace" });
				if (!filled.isFilled) return;
				used = { id: offered.id, rewrite: offered.rewrite };
				typingGeneration++;
				await update($, suggestion, () => null);
			};
			const dismiss = async () => {
				await update($, suggestion, () => null);
				await rateRewrite($, offered.id, "bad").catch(() => {});
			};

			return (
				<Box flexDirection="column">
					<Box gap="sm">
						<Text dimColor>Rewrite</Text>
						<Button key="use" label="Use" onPress={take} />
						<Button key="dismiss" label="Dismiss" onPress={dismiss} />
					</Box>
					{changeMarkup(Text, offered.typed, offered.rewrite)}
				</Box>
			);
		}

		const shown = await read($, unrated);
		if (shown === null) return next(e);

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

async function rewriteAndRecord($: EngineInterface, prompt: string): Promise<Rewritten | undefined> {
	$.ui.status("Rewriting prompt…");
	const isDebugShown = (await $.store.get("debug")) === true;
	const result = await rewrite($, prompt, isDebugShown).catch((error: unknown) => {
		$.ui.log(`Rewrite failed (${String(error)})`);

		return undefined;
	});
	$.ui.status(undefined);

	if (result === undefined) return undefined;

	const { references, text, stages } = result;
	$.ui.log(`Rewrite: ${text}`);
	await update($, annotations, (shown) =>
		Object.fromEntries([...Object.entries(shown), [prompt, text] as const].slice(-MAX_ANNOTATIONS)),
	);
	const record: Timed = {
		id: `${await $.session.id()}-${await $.clock.now()}`,
		at: new Date(await $.clock.now()).toISOString(),
		prompt,
		references,
		rewrite: text,
		stages,
	};
	await save($, record).catch((error: unknown) => $.ui.log(`Rewrite not saved (${String(error)})`));

	return { id: record.id, text };
}

async function putInBox($: EngineInterface, typed: string, rewrite: string, isPainted: boolean): Promise<boolean> {
	const filled = await $.prompt.fill({ text: rewrite });

	if (!filled.isFilled) {
		$.ui.log(`Review unavailable (${filled.refusal ?? "refused"}): sent with the rewrite beside it`);

		return false;
	}

	await update($, awaitingReview, () => true);

	if (isPainted) {
		const painted = await $.prompt.paint({ text: rewrite, decorations: diffDecorations(wordDiff(typed, rewrite)) });
		if (!painted.isPainted) $.ui.log("Diff not painted: the box did not take it");
	}

	return true;
}

async function awaitChoice($: EngineInterface, typed: string, rewrite: string): Promise<Choice> {
	decide?.({ kind: "unanswered" });
	draft = undefined;
	const chosen = new Promise<Choice>((resolve) => {
		decide = resolve;
	});
	await update($, underReview, () => ({ typed, rewrite }));
	$.ui.status("Prompt rewriter: waiting for your choice…");
	const stop = new AbortController();
	void $.clock.sleep(REVIEW_TIMEOUT_MS, { signal: stop.signal }).then(
		() => decide?.({ kind: "unanswered" }),
		() => {},
	);
	const choice = await chosen;
	stop.abort();
	decide = undefined;
	draft = undefined;
	$.ui.status(undefined);
	await update($, underReview, () => null);

	return choice;
}

async function reviewDraft($: EngineInterface, typed: string): Promise<void> {
	const rewritten = await rewriteAndRecord($, typed);
	const box = await $.prompt.read();

	if (box.text !== typed) {
		$.ui.log("Rewrite not shown: the draft changed while it ran");

		return;
	}

	if (rewritten === undefined) {
		await update($, awaitingReview, () => true);
		$.ui.log("No rewrite: press Enter to send as typed");

		return;
	}

	if (!(await putInBox($, typed, rewritten.text, true))) {
		await update($, awaitingReview, () => true);
	}
}

function changeMarkup(Text: ReturnType<EngineInterface["ui"]["resolve"]>["Text"], typed: string, rewrite: string) {
	return (
		<Text>
			{markup(typed, rewrite).flatMap((segment, index) => [
				segment.gap,
				...(segment.kind === "same"
					? [<Text key={`same-${index}`}>{segment.text}</Text>]
					: [
							segment.removed === "" ? "" : (
								<Text key={`removed-${index}`} color="error" strikethrough>
									{segment.removed}
								</Text>
							),
							segment.removed !== "" && segment.added !== "" ? " " : "",
							segment.added === "" ? "" : (
								<Text key={`added-${index}`} backgroundColor="diffAddedDimmed">
									{segment.added}
								</Text>
							),
						]),
			].filter((part) => part !== ""))}
		</Text>
	);
}

async function suggestAfterPause($: EngineInterface, generation: number): Promise<void> {
	await $.clock.sleep(PAUSE_MS);
	if (generation !== typingGeneration) return;

	const box = await $.prompt.read();
	const typed = box.text;
	if (typed.trim().length < MIN_LENGTH || typed.trimStart().startsWith("/")) return;

	const rewritten = await rewriteAndRecord($, typed);
	if (rewritten === undefined || generation !== typingGeneration) return;
	if ((await $.prompt.read()).text !== typed) return;
	if (rewritten.text.trim() === typed.trim()) return;

	await update($, suggestion, () => ({ id: rewritten.id, typed, rewrite: rewritten.text }));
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

async function rewrite(
	$: EngineInterface,
	text: string,
	isDebugShown: boolean,
): Promise<{ references: Extracted; text: string; stages: Stages } | undefined> {
	const to = isDebugShown ? "transcript" : "debug";
	const stop = new AbortController();
	void $.clock.sleep(STAGE_TIMEOUT_MS, { signal: stop.signal }).then(
		() => stop.abort(),
		() => {},
	);
	const forkedAt = await $.clock.now();
	const extracted = await $.model.fork({ prompt: extractPrompt(text), effort: "low" }, { signal: stop.signal });
	stop.abort();
	const referencesStage =
		"usage" in extracted
			? { ms: (await $.clock.now()) - forkedAt, usage: extracted.usage, effort: extracted.effort }
			: undefined;

	if (!extracted.isAnswered && extracted.reason !== "nothing-to-fork") {
		$.ui.log(`References skipped (${extracted.reason})`);
	}

	const parsed = extracted.isAnswered ? parse(EXTRACTED, extracted.text) : undefined;
	if (extracted.isAnswered && parsed === undefined) {
		$.ui.log(`Extract unreadable: ${extracted.text}`, { to });
	}
	let references = parsed ?? NOTHING_EXTRACTED;

	for (const ambiguity of references.ambiguities.slice(0, MAX_QUESTIONS)) {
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
	$.ui.log(`Extract: ${JSON.stringify(references)}`, { to });

	const completedAt = await $.clock.now();
	const rewritten = await $.model.complete({
		model: await $.session.model(),
		system: REWRITE,
		prompt: JSON.stringify({ prompt: text, references }),
		schema: REWRITTEN,
		effort: "low",
		timeoutMs: STAGE_TIMEOUT_MS,
	});

	if (!rewritten.isAnswered) {
		$.ui.log(`No rewrite (${rewritten.reason})`);

		return undefined;
	}

	const answer = parse(REWRITTEN, rewritten.text)?.rewrite.trim() || undefined;
	if (answer === undefined) {
		$.ui.log(`No rewrite (unreadable reply: ${rewritten.text.slice(0, 200)})`);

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
		text: answer,
		stages: { references: referencesStage, rewrite: rewriteStage },
	};
}
