import { WorkerEntrypoint } from "cloudflare:workers";

import * as agent from "./main.js";
import { pack } from "./bytes.js";
import { tagged } from "./responses.js";

/*
 * The isolate's entrypoint: it calls the agent's default export, tags what comes back, and
 * collects whatever the module printed. The isolate is built and disposed per call, so
 * clobbering console here costs nothing.
 */
export default class extends WorkerEntrypoint {
	async evaluate() {
		const logs = [];

		console.log = (...parts) => { logs.push(parts.map(String).join(" ")); };
		console.warn = (...parts) => { logs.push(`[warn] ${parts.map(String).join(" ")}`); };
		console.error = (...parts) => { logs.push(`[error] ${parts.map(String).join(" ")}`); };

		try {
			if (typeof agent.default !== "function") throw new Error("the default export must be a function");

			const result = await Promise.race([
				agent.default(),
				new Promise((resolve, reject) => {
					setTimeout(() => reject(new Error("Execution timed out")), this.env.TIMEOUT_MS);
				}),
			]);

			return { result: pack(await tagged(result)), logs };
		} catch (error) {
			return { result: undefined, error: error instanceof Error ? error.message : String(error), logs };
		}
	}
}
