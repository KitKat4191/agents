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

The layout is Node's, because the agent already knows it: the directory is named for the
specifier, and what it holds is a real `declare module "virtual:state" { … }` — so
`import { glob } from "virtual:state"` and `/node_modules/virtual:state/index.d.ts` are the
same fact written twice, and a compiler resolves the second to check the first. Discovery is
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

`export const host = await readFile(...)` now works, by rewriting rather than by
finding a way around workerd. The runtime forbids asynchronous I/O in module global
scope and a module's top level *is* global scope, whatever reaches it: a dynamic
`import()` from inside the handler refuses identically, measured both ways, and
costs the stack trace the static import gives. The `new_module_registry` flag
cannot be tried from here — workerd wants `--experimental` on its command line,
which Miniflare does not pass.

What workerd never forbade is top-level `await` itself. `await Promise.resolve(7)`
at module scope evaluates and runs; only the I/O is refused. `src/module.ts` used to
reject both, which cost every legitimate use of it.

So a module that awaits at its top level is rewritten: the imports stay, and
everything from the first `await` on moves inside the default export, with a named
export left at module scope as `export let` for the body to assign. Module scope
keeps nothing but imports, so there is no module-scope I/O left to refuse. A module
that does not await is handed back byte-identical, so the line numbers workerd
reports still point at what the agent wrote — only a module that opts in pays.

## Why the mod draws and does not run

Claude Code's function hooks ([anthropics/claude-code#91870](https://github.com/anthropics/claude-code/issues/91870))
give a plugin `$`, and `$` is its only channel for side effects: every call on it is an event a
hook above can see, rewrite or refuse. That is a real property, and it is tempting to run the
sandbox's capabilities through it so that every file the agent's code touches is an event. We
built that, ran it, and took it out. What it cost, measured rather than guessed:

- **A second runtime and a protocol.** A hooks module has no Node — tested: no `process`, no
  `Bun`, no `require`, no `WebAssembly`, no `node:` import static or dynamic — so Miniflare cannot
  live there and the sandbox needs a process of its own. And `$` only ever initiates, so the
  sandbox cannot call up: each capability call has to park and be carried out on a request the mod
  makes. That is ~600 lines of broker, protocol and filesystem adapter.
- **Ten times the latency on file-heavy work.** `searchFiles` over 14 files: 26 ms in-process
  against 250 ms brokered, 73 crossings, one per step, because the stdlib awaits each call in turn.
- **A guarantee weaker than it looks.** `sh` crosses as one `process.run` whose argv is
  `["sh", "-c", "<whatever the model wrote>"]`. A policy hook on `fs.write` is routed around by
  `sh("echo x > …")`. Every effect is visible; only the non-shell ones are judgeable.
- **An unexplained failure.** Roughly one run in five failed with an `ENOENT` that no probe
  explained: `$.fs` was healthy, the providers were wired correctly when observed, and it survived
  changing the isolate naming and the whole protocol.

Two alternatives were built far enough to measure. **workerd alone**, with no Node at all, is a
smaller stack — it deletes Miniflare, the `cloudflare:workers` shim and a process, and workerd's
own runtime forbids host disk rather than us declining to reach it — and it ran the same workload
at 84–108 ms, faster than the Node daemon. **Cap'n Web** over a custom transport removes the
hand-rolled protocol entirely and works inside the hooks realm (a vendored 57 kB bundle, a real
round trip). Neither is in the tree: the first still carried the unexplained failure, and the
second was 3–4× slower than the protocol it replaced, for reasons in our transport rather than
theirs.

So the mod keeps the one job that needs a mod and nothing else can do: drawing the row. That is
one hook and one call on `$`, and `claude plugin validate` prints both. The execution path is the
MCP server, which was never the problem.

The branch is `789de3a` if any of it is wanted back.

## Why the sandbox may reach the network, and through what

`globalOutbound: null` refused the network outright, so `fetch` inside a module threw and every
web read went out through `sh` and `curl` — quoting hazards, a process per request, and the
response as text to be parsed back.

It is now `undefined`, which inherits the runtime's own outbound: workerd does the fetching, with
its own HTTP stack, TLS and content decoding.

A service binding was tried first, so that every request would be the host's to answer, refuse or
rewrite. It works, and it costs: Miniflare's `Request` is not Node's, so each call has to be
rebuilt from its parts, and Node decodes a body while leaving the header that says it is encoded,
which makes workerd decode it twice — *"Brotli decompression failed"* against a real site. Two
bugs bought a hook nothing was using. It is ~15 lines to put back when a policy exists to run
there; until then the runtime does it better.

That widens what a module can do, and the widening is deliberate. `sh` already made the network
reachable through `curl` — this only removes the shell from the path.

## Security posture

workerd's own README: "**WARNING: `workerd` is not a hardened sandbox.** ...
When using `workerd` to run possibly-malicious code, you must run it inside an
appropriate secure sandbox, such as a virtual machine."

For this threat model — code an LLM wrote, where the risk is mistakes and prompt
injection rather than a V8 0-day — the capability boundary is the part that
matters, and it is fully present. Defence in depth composes cleanly later:
bubblewrap or Landlock around the workerd process, no executor change.
