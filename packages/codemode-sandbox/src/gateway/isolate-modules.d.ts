/*
 * The isolate's modules are inlined as text by build.js, not linked, so the specifier resolves
 * to their source rather than to their exports.
 */
declare module "isolate:*" {
	const source: string;

	export default source;
}
