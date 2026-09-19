const compatibilityDate = "2026-01-01";
const identifier = /^[A-Za-z_$][A-Za-z0-9_$]*$/u;

function message(error) {
	return error instanceof Error ? error.message : String(error);
}

function dispose(resource) {
	resource?.[Symbol.dispose]?.();
}

/*
 * Bytes do not survive the JSON the host bridge is made of: a Uint8Array leaves as a plain
 * indexed object, and a Buffer read off disk comes back as one. Both sides tag them instead.
 * The host's half is src/bytes.ts, which differs only in reaching for Buffer where workerd has
 * base64 methods on Uint8Array itself.
 */
function bytesModule() {
	return `const tag = "codemode/bytes";

function plain(value) {
	if (typeof value !== "object" || value === null) return false;

	const prototype = Object.getPrototypeOf(value);

	return prototype === Object.prototype || prototype === null;
}

export function pack(value) {
	if (value instanceof Uint8Array) return { [tag]: value.toBase64() };
	if (Array.isArray(value)) return value.map((entry) => pack(entry));
	if (!plain(value)) return value;

	return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, pack(entry)]));
}

export function unpack(value) {
	if (Array.isArray(value)) return value.map((entry) => unpack(entry));
	if (!plain(value)) return value;

	const encoded = value[tag];

	if (typeof encoded === "string") return Uint8Array.fromBase64(encoded);

	return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, unpack(entry)]));
}
`;
}

/*
 * What a fetched value is, said by whoever served it. A content type is a fact about the body,
 * where reading the body and deciding what it resembles is a guess. The sandbox is the last place
 * that fact exists — past here a body is a string like any other — so a Response is turned into a
 * tag while it can still say what it is.
 */
const responsesSource = `const documents = new Map([
	["text/markdown", "markdown"],
	["text/x-markdown", "markdown"],
	["text/x-diff", "diff"],
	["text/x-patch", "diff"],
	["application/x-patch", "diff"],
]);

const languages = new Map([
	["text/javascript", "javascript"],
	["application/javascript", "javascript"],
	["text/typescript", "typescript"],
	["application/typescript", "typescript"],
	["application/json", "json"],
	["text/html", "html"],
	["text/css", "css"],
	["text/xml", "xml"],
	["application/xml", "xml"],
]);

function mediaType(response) {
	return (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
}

async function envelope(response) {
	const type = mediaType(response);

	if (type.startsWith("image/")) {
		const bytes = new Uint8Array(await response.arrayBuffer());

		return { "codemode/content": "image", value: bytes.toBase64(), mimeType: type };
	}

	const value = await response.text();
	const language = languages.get(type);

	if (language !== undefined) return { "codemode/content": "code", value, language };

	return { "codemode/content": documents.get(type) ?? "text", value };
}

function plain(value) {
	if (typeof value !== "object" || value === null) return false;

	const prototype = Object.getPrototypeOf(value);

	return prototype === Object.prototype || prototype === null;
}

export async function tagged(value) {
	if (value instanceof Response) return envelope(value);
	if (Array.isArray(value)) return Promise.all(value.map((entry) => tagged(entry)));
	if (!plain(value)) return value;

	/* A module's own tag is final: a Response inside one fills it in, it does not replace it. */
	if ("codemode/content" in value) {
		const inner = await tagged(value.value);
		const resolved = plain(inner) && "codemode/content" in inner ? inner.value : inner;

		return { ...value, value: resolved };
	}

	const entries = await Promise.all(
		Object.entries(value).map(async ([key, entry]) => [key, await tagged(entry)]),
	);

	return Object.fromEntries(entries);
}
`;

function capabilityModule(provider, methods) {
	const exported = methods
		.filter((method) => identifier.test(method))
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

function entrypointModule(timeoutMs) {
	return `import { WorkerEntrypoint } from "cloudflare:workers";

import * as agent from "./main.js";
import { pack } from "./bytes.js";
import { tagged } from "./responses.js";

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

			return { result: pack(await tagged(result)), logs };
		} catch (error) {
			return { result: undefined, error: error instanceof Error ? error.message : String(error), logs };
		}
	}
}
`;
}

function contentModule(kinds) {
	const tags = kinds
		.filter((kind) => identifier.test(kind))
		.map((kind) => `export const ${kind} = (value, options) => envelope(${JSON.stringify(kind)}, value, options);`)
		.join("\n");

	return `function base64(bytes) {
	if (typeof bytes.toBase64 === "function") return bytes.toBase64();

	let binary = "";

	for (const byte of bytes) binary += String.fromCharCode(byte);

	return btoa(binary);
}

function envelope(kind, value, options) {
	const encoded = kind === "image" && typeof value !== "string" ? base64(value) : value;

	return { "codemode/content": kind, value: encoded, ...options };
}

${tags}
`;
}

function argumentsModule(args) {
	return Object.entries(args)
		.filter(([name]) => identifier.test(name))
		.map(([name, value]) => `export const ${name} = ${JSON.stringify(value)};`)
		.join("\n");
}

function sandboxModules({ code, names, timeoutMs, args }) {
	const modules = {
		"bytes.js": { js: bytesModule() },
		"executor.js": { js: entrypointModule(timeoutMs) },
		"main.js": { js: code },
		"responses.js": { js: responsesSource },
	};

	for (const [provider, methods] of Object.entries(names)) {
		modules[`virtual:${provider}`] = {
			js: provider === "content" ? contentModule(methods) : capabilityModule(provider, methods),
		};
	}

	if (args) modules["virtual:arguments"] = { js: argumentsModule(args) };

	return modules;
}

async function evaluate(env, modules) {
	const worker = env.LOADER.load({
		compatibilityDate,
		mainModule: "executor.js",
		modules,
		/* Undefined inherits the runtime's own outbound; workerd does the fetching. */
		globalOutbound: undefined,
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
		const { code, names, args, timeoutMs } = await request.json();

		try {
			return Response.json(await evaluate(env, sandboxModules({ code, names, timeoutMs, args })));
		} catch (error) {
			return Response.json({ result: undefined, error: message(error) });
		}
	},
};
