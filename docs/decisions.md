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

What it costs: the `code` tool description is now ~12 KB, of which 10.7 KB is
Cloudflare's `STATE_TYPES` pasted in whole. That is a fixed toll on every context,
paid to stop the model spending turns and tokens driving `sh` pipelines instead.

## Why `sh` exists, and what it costs

Exposing a shell reopens most of what the isolate closes: a command can do
anything the host user can. It is kept because the tool is not useful without
it. What is gained is not confinement but a single auditable chokepoint, plus
the auto-mode classifier still reading the code. This is the honest limit of the
design.

`state.*` shrank it: no file is read, searched or rewritten through a shell any
more. What still needs one — builds, package managers, git — is what `roadmap.md`
works through next.

## Why the export-statement idea was dropped

Workerd forbids asynchronous I/O in module global scope, and a module's top
level *is* global scope. Export statements can only appear at the top level.
So `export default await state.readFile(...)` is unreachable by construction.

Cloudflare's `normalizeCode` unwraps `export default` only when it is the entire
module; any preceding statement leaves an illegal `export` inside an arrow
function. Supporting the full form would need an acorn rewrite of every export
into an assignment. Judged not worth it — a single `return` of an object covers
the same ground.

## Security posture

workerd's own README: "**WARNING: `workerd` is not a hardened sandbox.** ...
When using `workerd` to run possibly-malicious code, you must run it inside an
appropriate secure sandbox, such as a virtual machine."

For this threat model — code an LLM wrote, where the risk is mistakes and prompt
injection rather than a V8 0-day — the capability boundary is the part that
matters, and it is fully present. Defence in depth composes cleanly later:
bubblewrap or Landlock around the workerd process, no executor change.
