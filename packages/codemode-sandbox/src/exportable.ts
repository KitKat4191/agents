/*
 * A capability method reaches the sandbox as `export const <name>`, so a name that is not a valid
 * JavaScript identifier cannot be exported at all. The module the isolate runs and the
 * declarations an agent reads are generated from the same list, and drop the same names.
 * See docs/gotchas.md.
 */
const identifier = /^[A-Za-z_$][A-Za-z0-9_$]*$/u;

export function exportable(names: string[]): string[] {
	return names.filter((name) => identifier.test(name));
}
