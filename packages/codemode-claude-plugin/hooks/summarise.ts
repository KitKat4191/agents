import { bounded } from "./bounded.ts";

/* Enough rows for any transcript a person scrolls back through, and bounded all the same. */
const remembered = 256;

/* A module longer than this says what it is in its first lines; the rest is not worth sending. */
const promptLimit = 2000;

/* What the row has room for. */
const phraseLimit = 60;

/*
 * The same phrase a call may pass as `summary` itself, asked for rather than required — which is
 * what lets the tool stop spending the model's tokens on one for every call.
 */
const system = [
	"You label one tool call for a line of a terminal transcript.",
	"Answer with a gerund phrase of a few words and nothing else:",
	'"Reading the manifest", "Counting the tests", "Diffing two generated trees".',
	"Sentence case, no trailing period, no quotes, at most six words.",
	"Never answer with a sentence, a list, or verse.",
].join(" ");

/*
 * What came back: the phrase, or the empty string when the answer was no use — which is not
 * asked for a second time. What has not come back yet is in `sent`.
 */
const summaries = bounded<string>(remembered);

/* The ids asked for and not yet settled; it drains as they do. */
const sent = new Set<string>();

const asking = new Set<Promise<unknown>>();

/* What is still being asked for, so a caller can wait on what a row deliberately does not. */
export function pending(): Promise<unknown> {
	return Promise.all(asking);
}

function phrase(reply: string): string {
	const [first] = reply.trim().split("\n");

	return (first ?? "").replaceAll(/^["']+|["'.]+$/gu, "").slice(0, phraseLimit);
}

/* The phrase naming a call, and whether one is still on its way. */
export interface Naming {
	phrase?: string;
	pending: boolean;
}

export interface Asking {
	complete: (request: { model: string; prompt: string; system: string; maxTokens: number }) => Promise<string>;
	repaint: () => void;
}

/*
 * What this call is doing, once something has come back. Nothing on the first draw: the request
 * goes out detached and the row is repainted when it lands, so drawing never waits on a model.
 */
export function summaryFor(ask: Asking, id: string, code: string): Naming {
	const known = summaries.get(id);

	if (known !== undefined) return { phrase: known === "" ? undefined : known, pending: false };
	if (sent.has(id)) return { pending: true };

	sent.add(id);

	const request = ask
		.complete({ model: "haiku", system, prompt: code.slice(0, promptLimit), maxTokens: 32 })
		.then((reply) => {
			summaries.set(id, phrase(reply));
			sent.delete(id);
			ask.repaint();
		})
		.catch(() => {
			/* A label is worth no noise: the row keeps its line count, and asks no second time. */
			summaries.set(id, "");
			sent.delete(id);
		});

	asking.add(request);
	void request.then(() => asking.delete(request));

	return { pending: true };
}
