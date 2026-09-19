import bytes from "isolate:bytes.js";
import content from "isolate:content.js";
import executor from "isolate:executor.js";
import responses from "isolate:responses.js";

import { argumentsModule, capabilityModule, contentExports } from "./generate.js";

const compatibilityDate = "2026-01-01";

function message(error) {
	return error instanceof Error ? error.message : String(error);
}

function dispose(resource) {
	resource?.[Symbol.dispose]?.();
}

/* The module map the isolate is built from. Its keys are the specifiers the agent's module,
   and the isolate's own entrypoint, resolve against. */
function sandboxModules({ code, names, args }) {
	const modules = {
		"bytes.js": { js: bytes },
		"executor.js": { js: executor },
		"main.js": { js: code },
		"responses.js": { js: responses },
	};

	for (const [provider, methods] of Object.entries(names)) {
		modules[`virtual:${provider}`] = {
			js: provider === "content" ? content + contentExports(methods) : capabilityModule(provider, methods),
		};
	}

	if (args) modules["virtual:arguments"] = { js: argumentsModule(args) };

	return modules;
}

async function evaluate(env, modules, timeoutMs) {
	const worker = env.LOADER.load({
		compatibilityDate,
		mainModule: "executor.js",
		modules,
		/* Undefined inherits the runtime's own outbound; workerd does the fetching. */
		globalOutbound: undefined,
		env: { HOST: env.HOST, TIMEOUT_MS: timeoutMs },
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
		const { code, names, args, timeoutMs } = await request.json();

		try {
			return Response.json(await evaluate(env, sandboxModules({ code, names, args }), timeoutMs));
		} catch (error) {
			return Response.json({ result: undefined, error: message(error) });
		}
	},
};
