const compatibilityDate = "2026-01-01";
const identifier = /^[A-Za-z_$][A-Za-z0-9_$]*$/u;

function message(error) {
	return error instanceof Error ? error.message : String(error);
}

function dispose(resource) {
	resource?.[Symbol.dispose]?.();
}

function capabilityModule(provider, methods) {
	const exported = methods
		.filter((method) => identifier.test(method))
		.map((method) => `export const ${method} = (...args) => call(${JSON.stringify(method)}, args);`)
		.join("\n");

	return `import { env } from "cloudflare:workers";

async function call(method, args) {
	const response = await env.HOST.fetch("http://host/", {
		method: "POST",
		body: JSON.stringify({ provider: ${JSON.stringify(provider)}, method, args }),
	});
	const reply = await response.json();

	if (reply.error) throw new Error(reply.error);

	return reply.value;
}

${exported}
`;
}

function entrypointModule(timeoutMs) {
	return `import { WorkerEntrypoint } from "cloudflare:workers";

import * as agent from "./main.js";

export default class extends WorkerEntrypoint {
	async evaluate() {
		const logs = [];

		console.log = (...parts) => { logs.push(parts.map(String).join(" ")); };
		console.warn = (...parts) => { logs.push("[warn] " + parts.map(String).join(" ")); };
		console.error = (...parts) => { logs.push("[error] " + parts.map(String).join(" ")); };

		try {
			if (typeof agent.default !== "function") throw new Error("the default export must be a function");

			const result = await Promise.race([
				agent.default(),
				new Promise((_, reject) => {
					setTimeout(() => reject(new Error("Execution timed out")), ${timeoutMs});
				}),
			]);

			return { result, logs };
		} catch (error) {
			return { result: undefined, error: error instanceof Error ? error.message : String(error), logs };
		}
	}
}
`;
}

function sandboxModules(code, names, timeoutMs) {
	const modules = {
		"executor.js": { js: entrypointModule(timeoutMs) },
		"main.js": { js: code },
	};

	for (const [provider, methods] of Object.entries(names)) {
		modules[provider] = { js: capabilityModule(provider, methods) };
	}

	return modules;
}

async function evaluate(env, modules) {
	const worker = env.LOADER.load({
		compatibilityDate,
		mainModule: "executor.js",
		modules,
		// oxlint-disable-next-line unicorn/no-null -- null denies the network, undefined inherits it
		globalOutbound: null,
		env: { HOST: env.HOST },
	});

	try {
		const entrypoint = worker.getEntrypoint();

		try {
			return await entrypoint.evaluate();
		} finally {
			dispose(entrypoint);
		}
	} finally {
		dispose(worker);
	}
}

export default {
	async fetch(request, env) {
		const { code, names, timeoutMs } = await request.json();

		try {
			return Response.json(await evaluate(env, sandboxModules(code, names, timeoutMs)));
		} catch (error) {
			return Response.json({ result: undefined, error: message(error) });
		}
	},
};
