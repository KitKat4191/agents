import type { BrokerOp, BrokerOps } from "./broker.ts";

type Answer = (...args: never[]) => unknown;

interface Call {
	op: BrokerOp;
	args: unknown[];
}

/* Stands in for the mod: records what crossed, and answers with what $ would. */
export function asker(answers: Partial<Record<BrokerOp, Answer>>) {
	const calls: Call[] = [];

	function ask<Op extends BrokerOp>(
		op: Op,
		...args: BrokerOps[Op]["args"]
	): Promise<BrokerOps[Op]["value"]> {
		calls.push({ op, args });

		const answer = answers[op];

		if (answer === undefined) throw new Error(`the test has no answer for ${op}`);

		return Promise.resolve((answer as (...given: unknown[]) => BrokerOps[Op]["value"])(...args));
	}

	return { ask, calls };
}

export const ok = { exitCode: 0, stdout: "", stderr: "" };

