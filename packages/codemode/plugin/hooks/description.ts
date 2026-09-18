export const description = `Run JavaScript in a sandboxed V8 isolate and return its value.

The code is an ES module. Export a default function; it is called with no arguments
and its return value is the result. Anything you console.log comes back alongside it.
Await only inside that function — workerd forbids I/O at module top level.

The sandbox has no network and no process, and reaches the host only through what it
imports. It does have a filesystem of its own, in memory, which is never written to the
host disk and which survives between calls:

    /node_modules   one directory per importable module, each with a package.json and
                    an index.d.ts declaring every name it exports
    /workspace      empty and yours; keep intermediate results here rather than in
                    the answer you return

Read /node_modules first — that is how you find out what you can import and what it
takes. The sandbox filesystem is itself the module "sandbox", declared there like the
rest; five of its exports are enough to get started:

    readFile(args: { path: string }): Promise<string>;
    writeFile(args: { path: string; content: string }): Promise<void>;
    readdir(args: { path: string }): Promise<string[]>;
    glob(args: { pattern: string }): Promise<string[]>;
    searchFiles(args: { pattern: string; query: string; options?: StateSearchOptions }): Promise<StateFileSearchResult[]>;

    import { readdir, readFile } from "sandbox";

    export default async function () {
      return readdir({ path: "/node_modules" });
    }

A call that reaches the host can be refused there, and the refusal is thrown where you
made the call — so catch what you can carry on without.

Do the whole job in one execution. Loop, filter, join and aggregate here, then return
only the answer — that holds for declaration files as much as for data.
`;
