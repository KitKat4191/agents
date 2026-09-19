export const description = `Run JavaScript in a sandboxed V8 isolate and return its value.

The code is an ES module and answers with what it exports, so destructure straight into
them, renaming as you go: export const { stdout: tests } = await sh(...). A default
export instead is called with no arguments and returns the result. console.log comes too.

Await at the top level, including on the capabilities you import: such a module is
rewritten so the work runs inside a handler, which is what workerd requires.

The sandbox has no process of its own and reaches the host only through what it imports;
fetch goes out through the runtime. Its own filesystem is in memory, never written to the
host disk, and kept between calls:

    /node_modules   one directory per importable module, with its declarations
    /workspace      yours; keep intermediate results here rather than in the answer

Every importable module is named "virtual:...", a call's arguments among them. Read
/node_modules first: it is how you find what you can import and what each takes. The
sandbox filesystem is "virtual:sandbox", and a few of its exports get you started:

    readFile(args: { path: string }): Promise<string>;
    writeFile(args: { path: string; content: string }): Promise<void>;
    readdir(args: { path: string }): Promise<string[]>;
    glob(args: { pattern: string }): Promise<string[]>;
    searchFiles(args: { pattern: string; query: string; options?: StateSearchOptions }): Promise<StateFileSearchResult[]>;

    import { readdir } from "virtual:sandbox";

    export const modules = await readdir({ path: "/node_modules" });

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
