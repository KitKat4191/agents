import {
	type ExportNamedDeclaration,
	type ImportDeclaration,
	type Pattern,
	type Program,
	type VariableDeclaration,
	parse,
} from "acorn";

export type Prepared = { source: string } | { error: string };

const fence = "```";
const notFound = -1;

/* Capability modules are served by the host, not read off a disk, and say so in their name. */
const prefix = "virtual:";

const functions = new Set(["ArrowFunctionExpression", "FunctionDeclaration", "FunctionExpression"]);

function awaits(node: unknown): boolean {
	if (Array.isArray(node)) return node.some((entry) => awaits(entry));
	if (!node || typeof node !== "object") return false;

	const { type } = node as { type?: string };

	if (type === "AwaitExpression") return true;
	if (type !== undefined && functions.has(type)) return false;

	return Object.values(node).some((value) => awaits(value));
}

/* Every name a pattern binds, so a destructuring export still declares what it exports. */
function names(node: Pattern): string[] {
	if (node.type === "Identifier") return [node.name];
	if (node.type === "AssignmentPattern") return names(node.left);
	if (node.type === "RestElement") return names(node.argument);
	if (node.type === "ArrayPattern") {
		return node.elements.flatMap((entry) => (entry ? names(entry) : []));
	}
	if (node.type === "ObjectPattern") {
		return node.properties.flatMap((entry) =>
			entry.type === "RestElement" ? names(entry.argument) : names(entry.value),
		);
	}

	return [];
}

interface Edit {
	start: number;
	end: number;
	text: string;
}

interface Moved {
	edits: Edit[];
	bindings: string[];
	exports: string[];
	answer?: string;
}

/* An exported `const` becomes an assignment to the binding left behind at module scope. */
function assignment(source: string, node: VariableDeclaration, moved: Moved): string {
	return node.declarations
		.map((entry) => {
			const bound = names(entry.id);
			const pattern = source.slice(entry.id.start, entry.id.end);
			const init = entry.init ? source.slice(entry.init.start, entry.init.end) : "undefined";

			moved.exports.push(...bound);
			moved.bindings.push(...bound.map((name) => `export let ${name};`));

			return `(${pattern} = ${init})`;
		})
		.join(", ");
}

/*
 * How one moved statement is rewritten in place. Every edit spans the text it replaces, and the
 * text it replaces it with holds the same newlines, so no line moves.
 */
function edit(source: string, node: Program["body"][number], moved: Moved): void {
	if (node.type === "ExportDefaultDeclaration") {
		moved.edits.push(
			{ start: node.start, end: node.declaration.start, text: "const __agent = " },
			{ start: node.end, end: node.end, text: ";" },
		);
		moved.answer = "__agent()";

		return;
	}

	if (node.type !== "ExportNamedDeclaration") return;

	namedExport(source, node, moved);
}

/* The three shapes a named export takes, each rewritten within the text it already occupies. */
function namedExport(source: string, node: ExportNamedDeclaration, moved: Moved): void {
	if (node.declaration?.type === "VariableDeclaration") {
		moved.edits.push({
			start: node.start,
			end: node.end,
			text: `${assignment(source, node.declaration, moved)};`,
		});
	} else if (node.declaration) {
		/* A function or class declares no I/O; dropping `export ` leaves it where it was written. */
		moved.exports.push(node.declaration.id?.name ?? "");
		moved.edits.push({ start: node.start, end: node.declaration.start, text: "" });
	} else {
		moved.exports.push(
			...node.specifiers.map((entry) =>
				entry.exported.type === "Identifier" ? entry.exported.name : "",
			),
		);
		moved.edits.push({ start: node.start, end: node.end, text: ";" });
	}
}

/*
 * A capability call is asynchronous I/O, and workerd refuses that in module scope however the
 * module is reached — lazily imported, or imported from inside a handler, makes no difference.
 * Moving the work out of module scope is the only thing that does, so a module that awaits at its
 * top level is rewritten: the imports stay, and everything from the first await on runs inside a
 * default export, with each named export left behind as a binding the body assigns.
 *
 * The rewrite splices the original text rather than rebuilding it, so every line the agent wrote
 * keeps its number and a stack trace names the line they read. A module that already exports a
 * default and awaits nothing at its top level is handed back untouched.
 */
/* Where the rewrite starts, or nothing when the module already runs its work inside a handler. */
function splitAt(program: Program): number {
	const { body } = program;
	const from = body.findIndex((node) => node.type !== "ImportDeclaration" && awaits(node));

	if (from !== notFound) return from;
	if (body.some((node) => node.type === "ExportDefaultDeclaration")) return notFound;

	return body.findIndex((node) => node.type !== "ImportDeclaration");
}

function hoist(source: string, program: Program): string {
	const at = splitAt(program);

	if (at === notFound) return source;

	const { body } = program;
	const moved: Moved = { edits: [], bindings: [], exports: [] };

	for (const node of body.slice(at)) edit(source, node, moved);

	const named = moved.exports.filter(Boolean);
	const answer = moved.answer ?? (named.length > 0 ? `{ ${named.join(", ")} }` : "undefined");

	moved.edits.push({
		start: body[at]!.start,
		end: body[at]!.start,
		text: `${moved.bindings.join(" ")}${moved.bindings.length > 0 ? " " : ""}export default async function () { `,
	});

	const applied = moved.edits
		.toSorted((first, second) => second.start - first.start || second.end - first.end)
		.reduce((text, change) => text.slice(0, change.start) + change.text + text.slice(change.end), source);

	return `${applied}\n\treturn ${answer};\n}`;
}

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
		const exported = from.startsWith(prefix) ? capabilities[from.slice(prefix.length)] : undefined;

		if (!exported) {
			const available = Object.keys(capabilities).map((name) => `${prefix}${name}`);

			return `no capability module named ${quote(from)} (available: ${available.join(", ")})`;
		}

		const fault = specifierFault(from, exported, statement);

		if (fault) return fault;
	}

	return undefined;
}

/*
 * Each fault below reaches workerd as a bare "Failed to start Worker:" with nothing to act
 * on, so all of them are caught here first. See docs/gotchas.md.
 */
export function prepare(code: string, capabilities: Record<string, string[]>): Prepared {
	const source = unfence(code.trim());
	const parsed = read(source);

	if ("error" in parsed) return parsed;

	const fault = importFault(parsed.program, capabilities);

	return fault ? { error: fault } : { source: hoist(source, parsed.program) };
}
