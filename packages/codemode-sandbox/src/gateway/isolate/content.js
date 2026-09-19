/*
 * What a module says it is returning. The per-kind exports are appended by the gateway, which
 * knows which kinds the host offers; these are the helpers they are built from.
 */
/* The per-kind exports the gateway appends are this function's only callers. */
/* oxlint-disable-next-line eslint/no-unused-vars */
function envelope(kind, value, options) {
	const encoded = kind === "image" && typeof value !== "string" ? value.toBase64() : value;

	return { "codemode/content": kind, value: encoded, ...options };
}
