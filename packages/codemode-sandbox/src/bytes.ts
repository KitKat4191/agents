import { Buffer } from "node:buffer";

const tag = "codemode/bytes";

function plain(value: unknown): value is Record<string, unknown> {
	if (typeof value !== "object" || value === null) return false;

	const prototype = Object.getPrototypeOf(value);

	return prototype === Object.prototype || prototype === null;
}

/*
 * The bridge to the sandbox is JSON in both directions and bytes do not survive it: a Uint8Array
 * leaves as a plain indexed object, and a Buffer read off disk comes back as one. Both sides tag
 * them instead. The sandbox's half is bytesModule() in gateway.js, which differs only in reaching
 * for workerd's base64 methods where Node has Buffer. Anything that is not a plain object or an
 * array is left alone, so a Date still serialises the way JSON has always sent it.
 */
export function pack(value: unknown): unknown {
	if (value instanceof Uint8Array) return { [tag]: Buffer.from(value).toString("base64") };
	if (Array.isArray(value)) return value.map((entry) => pack(entry));
	if (!plain(value)) return value;

	return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, pack(entry)]));
}

export function unpack(value: unknown): unknown {
	if (Array.isArray(value)) return value.map((entry) => unpack(entry));
	if (!plain(value)) return value;

	const encoded = value[tag];

	if (typeof encoded === "string") return new Uint8Array(Buffer.from(encoded, "base64"));

	return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, unpack(entry)]));
}
