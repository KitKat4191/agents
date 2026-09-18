/*
 * The six calls the mod serves on `$`, each one the shape that noun already takes:
 * `fs.read` is `$.fs.read`, `process.run` is `$.process.run`. Everything the sandbox
 * does to the host is one of these, so the mod is a pass-through and the whole surface
 * fits in a table. See docs/architecture.md.
 */
export interface BrokerOps {
	"fs.read": { args: [path: string]; value: string };
	"fs.write": { args: [path: string, text: string]; value: void };
	"fs.list": { args: [path: string]; value: BrokerEntry[] };
	"fs.exists": { args: [path: string]; value: boolean };
	"fs.stat": { args: [path: string]; value: BrokerStat };
	"process.run": { args: [argv: readonly string[], init?: BrokerRunInit]; value: BrokerRunResult };
}

export type BrokerOp = keyof BrokerOps;

/* `$`'s own vocabulary for what an entry is; it does not name a symlink. */
export type BrokerKind = "file" | "dir" | "other";

export interface BrokerEntry {
	name: string;
	kind: BrokerKind;
	size: number;
}

export interface BrokerStat {
	kind: BrokerKind;
	size: number;
	mtimeMs: number;
}

export interface BrokerRunInit {
	cwd?: string;
	stdin?: string;
	timeoutMs?: number;
}

export interface BrokerRunResult {
	exitCode: number;
	stdout: string;
	stderr: string;
}

export interface BrokerRequest<Op extends BrokerOp = BrokerOp> {
	id: number;
	op: Op;
	args: BrokerOps[Op]["args"];
}

/* How everything under the broker reaches the mod: one call, named, with its arguments. */
export type Ask = <Op extends BrokerOp>(
	op: Op,
	...args: BrokerOps[Op]["args"]
) => Promise<BrokerOps[Op]["value"]>;

export type BrokerAnswer =
	| { id: number; value: unknown; error?: undefined }
	| { id: number; error: string; value?: undefined };

interface Pending {
	resolve: (value: never) => void;
	reject: (error: Error) => void;
}

/*
 * A capability call the sandbox made and the host cannot answer on its own: the promise
 * the caller awaits stays here until the mod answers it. Nothing below the broker reaches
 * the disk, so a run that is not being driven by a mod makes no progress rather than
 * quietly falling back to ambient access.
 */
export class Broker {
	#lastId = 0;
	#queued: BrokerRequest[] = [];
	#pending = new Map<number, Pending>();
	#wake: (() => void) | undefined;

	/* An arrow so it can be handed to the sandbox's capabilities on its own, as Ask. */
	ask: Ask = (op, ...args) => {
		this.#lastId += 1;

		const id = this.#lastId;

		return new Promise((resolve, reject) => {
			this.#pending.set(id, { resolve: resolve as Pending["resolve"], reject });
			this.#queued.push({ id, op, args } as BrokerRequest);
			this.#wake?.();
		});
	};

	take(): BrokerRequest[] {
		const taken = this.#queued;

		this.#queued = [];

		return taken;
	}

	settle(answers: readonly BrokerAnswer[]): void {
		for (const answer of answers) {
			const pending = this.#pending.get(answer.id);

			if (pending === undefined) throw new Error(`no capability call with id ${answer.id}`);

			this.#pending.delete(answer.id);

			if (answer.error === undefined) pending.resolve(answer.value as never);
			else pending.reject(new Error(answer.error));
		}
	}

	waitForWork(): Promise<void> {
		if (this.#queued.length > 0) return Promise.resolve();

		return new Promise((resolve) => {
			this.#wake = () => {
				this.#wake = undefined;
				resolve();
			};
		});
	}
}
