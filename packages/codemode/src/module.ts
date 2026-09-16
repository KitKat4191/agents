import { type ImportDeclaration, type Program, parse } from "acorn";

export type Prepared = { source: string } | { error: string };

const fence = "```";
const functions = new Set(["ArrowFunctionExpression", "FunctionDeclaration", "FunctionExpression"]);

function quote(value: string): string {
	return JSON.stringify(value);
}

function unfence(code: string): string {
	if (!code.startsWith(fence) || !code.endsWith(fence)) return code;

	const body = code.slice(fence.length, -fence.length);

	return body.slice(body.indexOf("\n") + 1).trimEnd();
}

function read(source: string): { program: Program } | { error: string } {
	try {
		return { program: parse(source, { ecmaVersion: "latest", sourceType: "module" }) };
	} catch (error) {
		const detail = error instanceof Error ? error.message : String(error);

		return { error: `the code is not valid JavaScript: ${detail}` };
	}
}

function awaits(node: unknown): boolean {
	if (Array.isArray(node)) return node.some((entry) => awaits(entry));
	if (!node || typeof node !== "object") return false;

	const { type } = node as { type?: string };

	if (type === "AwaitExpression") return true;
	if (type !== undefined && functions.has(type)) return false;

	return Object.values(node).some((value) => awaits(value));
}

function specifierFault(
	from: string,
	exported: string[],
	statement: ImportDeclaration,
): string | undefined {
	for (const specifier of statement.specifiers) {
		if (specifier.type === "ImportDefaultSpecifier") {
			return `${quote(from)} has no default export; import the methods by name`;
		}

		if (specifier.type === "ImportSpecifier") {
			const name =
				specifier.imported.type === "Identifier"
					? specifier.imported.name
					: String(specifier.imported.value);

			if (!exported.includes(name)) return `${quote(from)} has no export named ${quote(name)}`;
		}
	}

	return undefined;
}

function importFault(program: Program, capabilities: Record<string, string[]>): string | undefined {
	const imports = program.body.filter((statement) => statement.type === "ImportDeclaration");

	for (const statement of imports) {
		const from = String(statement.source.value);
		const exported = capabilities[from];

		if (!exported) {
			return `no capability module named ${quote(from)} (available: ${Object.keys(capabilities).join(", ")})`;
		}

		const fault = specifierFault(from, exported, statement);

		if (fault) return fault;
	}

	return undefined;
}

function topLevelAwaitFault(program: Program): string | undefined {
	return awaits(program.body)
		? "await is not allowed at module top level; move it inside the default export"
		: undefined;
}

function defaultExportFault(program: Program): string | undefined {
	return program.body.some((statement) => statement.type === "ExportDefaultDeclaration")
		? undefined
		: 'the code must be an ES module with a default export, e.g. "export default async function () { ... }"';
}

/*
 * Each fault below reaches workerd as a bare "Failed to start Worker:" with nothing to act
 * on, so all of them are caught here first. See docs/gotchas.md.
 */
export function prepare(code: string, capabilities: Record<string, string[]>): Prepared {
	const source = unfence(code.trim());
	const parsed = read(source);

	if ("error" in parsed) return parsed;

	const fault =
		importFault(parsed.program, capabilities) ??
		topLevelAwaitFault(parsed.program) ??
		defaultExportFault(parsed.program);

	return fault ? { error: fault } : { source };
}
