/*
 * The daemon's protocol, with no `$` in it: a hooks module's `$` is followed only into a
 * function declared beside it and never across an import, so every call on `$` is spelled
 * out in register.ts and what is left — the shape of a run — is here, and is testable.
 */

export interface Call {
	id: number;
	op: string;
	args: unknown[];
}

export type Answer = { id: number; value: unknown } | { id: number; error: string };

export type Step =
	| { kind: "calls"; calls: Call[] }
	| { kind: "waiting" }
	| { kind: "done"; text: string; isError: boolean };

export interface Outcome {
	text: string;
	isError: boolean;
}

export interface Run {
	post: (path: string, payload: unknown) => Promise<Record<string, unknown>>;
	serve: (call: Call) => Promise<Answer>;
	code: string;
}

/* Private to the user where the system gives us somewhere private, and one daemon per session. */
export function addressPath(session: { runtimeDir: string | undefined; sessionId: string }): string {
	const directory = (session.runtimeDir ?? "/tmp").replace(/\/$/u, "");

	return `${directory}/codemode-${session.sessionId}.json`;
}

/*
 * One run: each step hands up the calls the sandboxed code is waiting on, and the answers
 * go back with the next. A step with nothing to report keeps the exchange short rather than
 * holding a request open for the length of the run.
 */
export async function runToCompletion({ post, serve, code }: Run): Promise<Outcome> {
	const { runId } = (await post("/run", { code })) as { runId: string };
	let step = (await post("/step", { runId })) as unknown as Step;

	while (step.kind !== "done") {
		const calls = step.kind === "calls" ? step.calls : [];
		const answers = await Promise.all(calls.map((call) => serve(call)));

		step = (await post("/step", { runId, answers })) as unknown as Step;
	}

	return { text: step.text, isError: step.isError };
}
