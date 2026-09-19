/*
 * The bridge to the sandbox is JSON in both directions and bytes do not survive it: a Uint8Array
 * leaves as a plain indexed object, and a Buffer read off disk comes back as one. Both sides tag
 * them instead, walking the same shapes over the same tag — only the base64 primitive differs,
 * since Node reaches for Buffer where workerd has the methods on Uint8Array itself.
 */
const tag = "codemode/bytes";

/* Anything else is left alone, so a Date still serialises the way JSON has always sent it. */
export function plain(value: unknown): value is Record<string, unknown> {
	if (typeof value !== "object" || value === null) return false;

	const prototype = Object.getPrototypeOf(value);

	return prototype === Object.prototype || prototype === null;
}

interface Base64 {
	encode: (bytes: Uint8Array) => string;
	decode: (encoded: string) => Uint8Array;
}

export function createCodec({ encode, decode }: Base64) {
	function pack(value: unknown): unknown {
		if (value instanceof Uint8Array) return { [tag]: encode(value) };
		if (Array.isArray(value)) return value.map((entry) => pack(entry));
		if (!plain(value)) return value;

		return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, pack(entry)]));
	}

	function unpack(value: unknown): unknown {
		if (Array.isArray(value)) return value.map((entry) => unpack(entry));
		if (!plain(value)) return value;

		const encoded = value[tag];

		if (typeof encoded === "string") return decode(encoded);

		return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, unpack(entry)]));
	}

	return { pack, unpack };
}
