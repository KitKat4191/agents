/*
 * A map that forgets its oldest entry. A hooks module is loaded once and lives as long as the
 * session, so anything it keys by `tool_use_id` would otherwise grow for the length of it: one
 * entry for every row that ever drew, including the ones scrolled far out of sight.
 */
export interface Bounded<Value> {
	get: (id: string) => Value | undefined;
	has: (id: string) => boolean;
	set: (id: string, value: Value) => void;
	readonly size: number;
}

export function bounded<Value>(limit: number): Bounded<Value> {
	const entries = new Map<string, Value>();

	return {
		get: (id) => entries.get(id),
		has: (id) => entries.has(id),
		/* Newest last: a Map keeps insertion order, so the first key is the one to drop. */
		set(id, value) {
			entries.delete(id);
			entries.set(id, value);

			const [oldest] = entries.keys();

			if (entries.size > limit && oldest !== undefined) entries.delete(oldest);
		},
		get size() {
			return entries.size;
		},
	};
}
