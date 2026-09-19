import { exportable } from "../exportable.ts";

/*
 * One export per method the host offers, each an RPC back through the gateway's service binding.
 * Built per call because which providers stand on the isolate is the caller's choice.
 */
export function capabilityModule(provider, methods) {
	const exported = exportable(methods)
		.map((method) => `export const ${method} = (...args) => call(${JSON.stringify(method)}, args);`)
		.join("\n");

	return `import { env } from "cloudflare:workers";
import { pack, unpack } from "./bytes.js";

async function call(method, args) {
	const response = await env.HOST.fetch("http://host/", {
		method: "POST",
		body: JSON.stringify({ provider: ${JSON.stringify(provider)}, method, args: pack(args) }),
	});
	const reply = await response.json();

	if (reply.error) throw new Error(reply.error);

	return unpack(reply.value);
}

${exported}
`;
}

/* The kinds virtual:content offers, appended to the helpers isolate/content.js declares. */
export function contentExports(kinds) {
	return exportable(kinds)
		.map((kind) => `export const ${kind} = (value, options) => envelope(${JSON.stringify(kind)}, value, options);`)
		.join("\n");
}

/* This call's arguments, as the module the agent imports them from. */
export function argumentsModule(args) {
	return exportable(Object.keys(args))
		.map((name) => `export const ${name} = ${JSON.stringify(args[name])};`)
		.join("\n");
}
