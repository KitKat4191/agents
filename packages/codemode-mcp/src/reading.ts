/*
 * A result's content with the timing taken off it. Every call carries how long it took in the
 * first part's `_meta`, which is a moving value: a test that pins the content asks for the rest.
 */
export function plain(content: unknown): unknown {
	if (!Array.isArray(content)) return content;

	return content.map((part: { _meta?: Record<string, unknown> }) => {
		if (part._meta === undefined) return part;

		const kept = Object.fromEntries(
			Object.entries(part._meta).filter(([key]) => key !== "codemode/timing"),
		);

		return { ...part, _meta: kept };
	});
}

/* The first part that is not a label: what the call answered, not the name on it. */
export function answer(content: unknown): string {
	const parts = (Array.isArray(content) ? content : []) as {
		text?: string;
		_meta?: Record<string, unknown>;
	}[];

	return parts.find((part) => part._meta?.["codemode/encoding"] !== "label")?.text ?? "";
}

/* Each export by name, as the parts carry it. */
export function named(content: unknown): Record<string, string> {
	const parts = (Array.isArray(content) ? content : []) as {
		text?: string;
		_meta?: Record<string, unknown>;
	}[];

	return Object.fromEntries(
		parts
			.filter((part) => typeof part._meta?.["codemode/name"] === "string")
			.map((part) => [String(part._meta?.["codemode/name"]), part.text ?? ""]),
	);
}
