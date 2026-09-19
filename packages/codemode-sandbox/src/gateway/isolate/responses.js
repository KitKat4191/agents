import { plain } from "../../codec.ts";

/*
 * What a fetched value is, said by whoever served it. A content type is a fact about the body,
 * where reading the body and deciding what it resembles is a guess. The sandbox is the last place
 * that fact exists — past here a body is a string like any other — so a Response is turned into a
 * tag while it can still say what it is.
 */
const documents = new Map([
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
