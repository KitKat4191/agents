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
