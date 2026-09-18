# Decisions

Why this shape, and what was tried and rejected. Everything here was verified by
running it, not read.

## Why code execution at all

Anthropic, [Code execution with MCP](https://www.anthropic.com/engineering/code-execution-with-mcp)
and [Advanced tool use](https://www.anthropic.com/engineering/advanced-tool-use);
Cloudflare, [Code Mode](https://blog.cloudflare.com/code-mode/). The pattern
predates both: **CodeAct**, [arXiv 2402.01030](https://arxiv.org/abs/2402.01030),
ICML 2024, reports up to 20% higher success than JSON tool calls across 17
models. [OpenHands](https://arxiv.org/pdf/2407.16741v2) is the largest shipped
version; its whole action space is bash plus Python.

The win that matters here is not tokens, it is that intermediate results never
enter context. Reading sixteen files to produce one number costs one small
result instead of sixteen file bodies.

Counter-evidence worth keeping: [arXiv 2607.17598](https://arxiv.org/abs/2607.17598)
finds progressive disclosure "buys context, not intelligence" — redundant when
the agent can already navigate, decisive only once the corpus is too large.

## Why Miniflare and workerd

Cloudflare's `DynamicWorkerExecutor` needs `cloudflare:workers`, so it only runs
*inside* a Worker. Our capabilities need real disk and shell, which a Worker
cannot do. The resolution is to run their executor inside a local Worker and
bridge capability calls back out to Node.

Miniflare drives the `workerd` binary locally, offline, with no Cloudflare
account. The `workerLoader` binding is in the open-source runtime's own config
schema and Miniflare has a first-class plugin for it that returns no services —
nothing to reach, nothing to authenticate.

## Rejected

| Option | Why not |
| --- | --- |
| `DynamicWorkerExecutor` called directly from Node | Imports `cloudflare:workers`; only runs inside a Worker |
| `@cloudflare/sandbox` | Gives the sandbox its *own* container filesystem; the agent needs the host repo. Also needs Docker |
| `wrangler dev` / `unstable_startWorker` | Wrappers over Miniflare aimed at integration testing. Wrong altitude |
| `node:vm` | Node's own docs: "not a security mechanism. Do not use it to run untrusted code" |
| `isolated-vm` | Maintenance mode, and a 2026 critical advisory in the capability-sharing path we would rely on |
| `quickjs-emscripten` | The only *structural* boundary (WASM has no syscalls), but ~20x slower compute and unaudited. Keep in pocket if the threat model hardens |
| Containers / gVisor | 200–1200 ms per execution. Disqualified on latency |
| Bun as the runtime | Miniflare is a Node library; Bun support was verified only by experiment with no upstream statement. Removed that assumption |

## Why `state.*` rather than hand-written file capabilities

`@cloudflare/shell` is the filesystem half of codemode. Its `FileSystem` interface
is 19 methods of thin `node:fs` wrappers and is documented as runtime-neutral, but
both implementations Cloudflare ships are virtual — in-memory, and a SQLite-backed
`Workspace`. `NodeFileSystem` (`src/node-fs.ts`) is the missing one, and it is the
whole of the work: three hand-written file capabilities became ~45 of theirs —
search, glob, diff, JSON queries, transactional multi-file edits — each running in
the Node host under the same operating-system permissions as before.

What it cost, until the declarations moved onto the sandbox filesystem: a ~12 KB
tool description, of which 10.7 KB was Cloudflare's `STATE_TYPES` pasted in whole,
on every context whether or not the tool was used.

## Why there is a second filesystem, and why the docs live on it

Anthropic, [Code execution with MCP](https://www.anthropic.com/engineering/code-execution-with-mcp):
"Presenting tools as code on a filesystem allows models to read tool definitions
on-demand, rather than reading them all up-front." Their file tree is a real
directory of MCP servers; here it is one `code` tool, so the tree had to be built.

`sandbox` is a second `state.*` — the same 46 operations, the same declarations —
over `InMemoryFs` instead of the host disk. It costs one extra provider and no new
mechanism. On it:

    /node_modules/<module>/package.json   name, description, types
    /node_modules/<module>/index.d.ts     every name the module exports
    /workspace                            empty, writable, and never on the host disk

The layout is Node's, because the agent already knows it: a bare specifier resolves
to the directory of the same name, so `import { glob } from "state"` and
`/node_modules/state/index.d.ts` are the same fact written twice. Discovery is
`readdir`, and finding a signature is `searchFiles` — exploration is the API the
agent already has, not a second one for documentation.

The description is what is left once none of that has to be in it: 1.7 KB, down
from ~12 KB. It carries the module rule, the shape of the filesystem, and five
`sandbox` signatures — the minimum to read the rest, since you cannot `readFile`
your way to `readFile`. Those five are quoted verbatim from `STATE_TYPES` and a test
fails if they drift.

Two things this buys beyond the tokens. Intermediate work has somewhere to go that
is neither the host disk nor a context window, which is the same argument as the
tool itself applied to its own scratch. And a declaration read into the sandbox can
be filtered there, so asking what `replaceInFiles` takes costs three lines rather
than 10.7 KB.

The article's other suggestion, a `search_tools` tool, was rejected: it is a second
tool to find before you can find anything, and Claude Code defers MCP tools behind
tool search unless they mark themselves always-loaded. One always-loaded tool that
documents itself beats two.

An earlier version put the declarations behind a `types()` export on each module.
It worked, and it was one idea short: if the answer is a filesystem, exploring it
should be `readdir` rather than a bespoke call.

## Why `sh` exists, and what it costs

Exposing a shell reopens most of what the isolate closes: a command can do
anything the host user can. It is kept because the tool is not useful without
it. What is gained is not confinement but a single auditable chokepoint, plus
the auto-mode classifier still reading the code. This is the honest limit of the
design.

`state.*` shrank it: no file is read, searched or rewritten through a shell any
more. What still needs one — builds, package managers, git — is what `roadmap.md`
works through next.

## Why the code is a module

The alternative was Cloudflare's shape: a bare arrow function, with every
capability a global the sandbox defines before the body runs. Ordinary JavaScript
declares what it uses, and `import { glob } from "state"` says where `glob` came
from where `glob(...)` alone does not. It also names the boundary: two modules are
the whole channel out of the isolate, and the import list is the audit.

The cost is that `DynamicWorkerExecutor` had to go. It inlines the code into a
method body, so a top-level `import` is a syntax error there by construction;
`normalizeCode` compounds it by wrapping any module with more than one statement
in an arrow function. The gateway calls the Worker Loader itself instead, which
is ~40 lines more than the wrapper it replaced and puts `globalOutbound`, the
compatibility date, the console capture and the timeout in our hands.

`export default await state.readFile(...)` is still unreachable, and always will
be: workerd forbids asynchronous I/O in module global scope, and a module's top
level *is* global scope. Deferring the module behind a dynamic `import()` inside
the handler does not help — tested, same refusal. So the module exports a function
and the work happens inside it. A top-level `await` is refused by `src/module.ts`
before workerd can answer with `Failed to start Worker:`.

## Why the mod, and why a daemon under it

Claude Code's function hooks ([anthropics/claude-code#91870](https://github.com/anthropics/claude-code/issues/91870))
give a plugin `$`, and `$` is a plugin's only channel for side effects: every call on it
is an event, so a hook above can see it, rewrite it or refuse it, and an administrator can
withhold the noun entirely. Serving the sandbox's capabilities through `$` puts what the
agent's code does back inside the engine, which is exactly what `sh` and `state.*` stepped
outside of. The demonstration is a nine-line plugin that refuses `fs.write` outside the
project: the sandboxed code's write is refused, the file never appears, and the code
catches the refusal and carries on.

A daemon rather than a hooks module doing the work, because the environment a hooks module
runs in has no Node — `miniflare` cannot be imported there at all. A daemon rather than a
process per call, because workerd's cold start is ~400 ms against ~10 ms warm.

`$` only goes one way, so the daemon cannot call the mod: the run suspends and each step
hands up what it is waiting on. Two consequences worth naming. One run at a time, because
the bridge out of workerd (`Sandbox#serve`) carries no run id and two runs could not be
told apart. And a step answers `waiting` when there is nothing yet, rather than holding a
request open for the length of a run.

## Why six calls, at the `FileSystem` seam

`$.fs` has `read`, `write`, `list`, `exists` and `stat`, and `$.process` has `run`. The
`state.*` stdlib has 46 operations and `@cloudflare/shell`'s `FileSystem` has 19 methods,
so something has to decompose. Brokering at the stdlib's own level would mean
reimplementing `searchFiles`, `replaceInFiles` and the edit plans in the mod; brokering at
the `FileSystem` level means one adapter and the whole stdlib runs unchanged over it.

So the mod answers six calls and nothing else, and the daemon decomposes into them. The
operations `$.fs` has no member for — `mkdir`, `rm`, `cp`, `mv`, `symlink`, `readlink`,
`realpath`, and anything with bytes in it — cross as `$.process.run` of the command that
performs them, which is an event of its own and hookable as one. Bytes go through a
redirection (`base64 < "$1"`) so no argument ever carries them.

`glob` is the one that would have been pathological: walking with `$.fs.list` is a round
trip per directory, and `**/*.ts` walks `node_modules`. It crosses as a single `find`
instead, narrowed by an fnmatch pattern that is a superset of the glob, and matched exactly
here with `node:path`'s `matchesGlob`. `find`'s output is printed with a sentinel after it,
so output the host cut short is a failure that names the pattern rather than a short answer.

## Rejected for the mod

| Option | Why not |
| --- | --- |
| The mod calling the existing MCP server through `$.mcp.call` | A layer that adds nothing: the capabilities stay outside `$`, which is the whole point |
| A process per call | ~400 ms of workerd cold start on every call |
| `$.tool.call({ tool: "Bash" })` for `sh` | It runs the permission path — but this user denies `Bash`, so the sandbox's shell would be denied with it. `$.process.run` is the plugin's own noun and is hookable in its own right |
| Serving `rm` as `trash` | Policy baked into a mechanism. Every one of these is a `process.run` event, so a hook can rewrite it where policy belongs |
| Brokering the 46 `state.*` operations | The mod would reimplement Cloudflare's stdlib |
| Keeping the sandbox's own `FileSystem` and brokering only the decision | The data would still reach the disk outside `$`, so an audit would be of intentions, not effects |

## Security posture

workerd's own README: "**WARNING: `workerd` is not a hardened sandbox.** ...
When using `workerd` to run possibly-malicious code, you must run it inside an
appropriate secure sandbox, such as a virtual machine."

For this threat model — code an LLM wrote, where the risk is mistakes and prompt
injection rather than a V8 0-day — the capability boundary is the part that
matters, and it is fully present. Defence in depth composes cleanly later:
bubblewrap or Landlock around the workerd process, no executor change.
