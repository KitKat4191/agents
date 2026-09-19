interface Paths {
	scratch: string;
	declarations: string;
}

export function describe(paths: Paths): string {
	return `Run JavaScript in a sandboxed V8 isolate and return its value.

The code is an ES module and answers with what it exports, so destructure straight into
them, renaming as you go: export const { stdout: tests } = await sh(...). A default
export instead is called with no arguments and returns the result. console.log comes too.

Await at the top level, including on the capabilities you import: such a module is
rewritten so the work runs inside a handler, which is what workerd requires.

The isolate has no process and no filesystem of its own, and reaches the host only through
what it imports; fetch goes out through the runtime. What it reaches is the real machine:
"virtual:fs" is the filesystem a shell sees, at the same paths, and "virtual:codemode" runs
a command on it, so a path means one thing to both.

    readFile(args: { path: string }): Promise<string>;
    writeFile(args: { path: string; content: string }): Promise<void>;
    readdir(args: { path: string }): Promise<string[]>;
    glob(args: { pattern: string }): Promise<string[]>;
    searchFiles(args: { pattern: string; query: string; options?: StateSearchOptions }): Promise<StateFileSearchResult[]>;

    import { readFile } from "virtual:fs";

Every importable module is named "virtual:...". Each has a declaration file here, and
reading one is reading the module:

    ${paths.declarations}

"virtual:arguments" carries this call's arguments, cwd, home, platform, and scratch — a
directory of your own. Keep intermediate results there rather than in the answer.

Tag a value and it draws as that: code, diff, markdown and image, from "virtual:content".
Export a Response and it tags itself from the content type it was served with.

Read what a call answers: replaceInFile says how many it replaced, and replaceInFiles is
transactional with a dryRun that returns the diff. Reach for those before writing your own
check. The same for the language — destructure rather than bind a value to carry it a line.

A call that reaches the host can be refused there, and the refusal is thrown where you
made the call — so catch what you can carry on without.

Do the whole job in one execution. Loop, filter, join and aggregate here, then return
only the answer — that holds for declaration files as much as for data.
`;
}
