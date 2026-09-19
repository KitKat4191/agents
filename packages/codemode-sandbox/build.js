import { build } from "esbuild";

const gateway = new URL("src/gateway/", import.meta.url).pathname;
const prefix = "isolate:";

/* Plugin filters are matched by Go's regexp engine, which rejects the unicode flag. */
/* oxlint-disable eslint/require-unicode-regexp */
const isolateSpecifier = /^isolate:/;
const anyPath = /.*/;
/* oxlint-enable eslint/require-unicode-regexp */

/* The specifiers the loader's own module map resolves, which must survive into the text. */
const mapped = ["./main.js", "./bytes.js", "./responses.js"];

/*
 * An isolate module is shipped to the loader as text rather than linked into the gateway, so each
 * is bundled on its own — which is what lets one share code with the host side of the package.
 */
async function bundleIsolate(path) {
	const { outputFiles } = await build({
		entryPoints: [path],
		bundle: true,
		write: false,
		format: "esm",
		conditions: ["workerd"],
		external: [...mapped, "cloudflare:workers"],
		treeShaking: false,
	});

	return outputFiles[0].text;
}

const isolate = {
	name: "isolate",
	setup(plugin) {
		plugin.onResolve({ filter: isolateSpecifier }, (args) => ({
			path: `${gateway}isolate/${args.path.slice(prefix.length)}`,
			namespace: "isolate",
		}));

		plugin.onLoad({ filter: anyPath, namespace: "isolate" }, async (args) => ({
			contents: await bundleIsolate(args.path),
			loader: "text",
		}));
	},
};

await build({
	entryPoints: [`${gateway}index.js`],
	bundle: true,
	format: "esm",
	conditions: ["workerd"],
	external: ["cloudflare:workers"],
	outfile: new URL("dist/gateway.js", import.meta.url).pathname,
	plugins: [isolate],
});
