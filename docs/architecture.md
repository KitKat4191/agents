# Architecture

`codemode` exposes a single `code` tool. An agent sends an ES module; it runs in a
sandboxed V8 isolate with no network and no process, and reaches the outside world
only through capabilities it imports by name. One of those is a filesystem of its
own, which is also where it reads what the others do.

There are two front ends over one sandbox. The **MCP server** (`src/main.ts`) is the
original: the isolate's capabilities reach the disk in the server's own process, and
Claude Code sees one tool call carrying a string. The **mod** (`plugin/`) is a Claude
Code plugin whose hooks register the same tool and serve it from a daemon, and whose
capabilities reach nothing of their own — every one is a call on `$` that the engine,
its hooks and an administrator's policy can see, rewrite or refuse.

## The path of one call, through the MCP server

1. **Agent emits** `mcp__codemode__code` with a `code` string.
2. **Claude Code checks it.** The auto-mode classifier reads the code text and
   applies the user's `hard_deny` rules (verified: an `rm` inside the code is
   blocked).
3. **Over stdio** to the server process (`src/main.ts`, Node).
4. **`codeMcpServer`** (Cloudflare's) owns the `code` tool. It discovered `sh`
   from an inner MCP server and generated a TypeScript declaration from its JSON
   schema; that text was filed on the sandbox filesystem rather than left in the
   description, which is 1.7 KB of bootstrap and no declarations at all. It calls
   `executor.execute(code, providers)`.
5. **`Sandbox`** (`src/executor.ts`, ours) prepends the providers it was
   configured with — `state`, which `codeMcpServer` knows nothing about — parses
   the module with acorn (`src/module.ts`) and refuses anything workerd would
   report only as `Failed to start Worker:`. It POSTs the module to a long-lived
   Miniflare instance, which runs the `workerd` binary as a child process.
6. **The gateway** (`src/gateway.js`, bundled into `dist/`) runs inside workerd.
   It writes one module per capability, puts the agent's module beside them as
   `main.js`, and loads the set into a fresh isolate through the Worker Loader
   binding.
7. **The code runs.** The entry module imports `main.js` and calls its default
   export. A capability call crosses out of the isolate, out of workerd, and
   lands in `Sandbox#serve`, which runs the real Node function and returns JSON.
   The isolate's promise resolves.
8. **Back up** as `{ result, logs }`, through the gateway, to the MCP response.

Four processes deep: Claude Code, the Node server, workerd, and the isolate
inside it.

## The path of one call, through the mod

A hooks module runs in an environment with no Node, so `miniflare` cannot live in it;
and `$` only goes one way — the mod calls the host, never the other way about — so a
capability call cannot be pushed up to the mod. The run suspends instead.

1. **`session.start`** — `plugin/hooks/register.ts` calls `$.tool.register`, and the
   model is given `mcp__codemode__code` from that prompt on.
2. **The model calls it.** The mod's `tool.call` hook takes the call when the name is
   its own, and passes every other on with `next(e)`.
3. **The daemon, once per session.** `$.process.run` starts `src/daemon-main.ts`
   detached (`setsid`, output closed), because `$.process.run` waits for whatever it
   starts. The daemon writes `{ port, token, pid }` to a file under `XDG_RUNTIME_DIR`
   named for the session, mode 600; the mod polls for it, checks `/health` answers
   with that same pid, and remembers the address in `$.store`.
4. **`POST /run`** with the code; the daemon answers a run id. One run at a time: the
   bridge out of workerd carries no run of its own, so two at once could not be told
   apart.
5. **`POST /step`, repeatedly.** Each step answers `calls` (what the sandboxed code is
   waiting on), `waiting` (nothing yet, which keeps a request from being held open for
   the length of a run), or `done` (the rendered text).
6. **The mod serves each call on `$`** — `$.fs.read`, `$.fs.write`, `$.fs.list`,
   `$.fs.exists`, `$.fs.stat`, `$.process.run`, and nothing else — and posts the
   answers with the next step. A refusal is answered as that call's error, so it is
   thrown where the sandboxed code made the call rather than ending the run.
7. **`done`** carries the text the daemon rendered (`src/render.ts`), which the mod
   returns as the tool's result, or as `{ deny }` when the run failed.
8. **`session.end`** kills the daemon by its pid and forgets the address.

Inside the daemon the seam is `@cloudflare/shell`'s `FileSystem`: `BrokeredFileSystem`
implements its 19 methods over those six calls, so the whole `state.*` stdlib — search,
glob, diff, transactional edits — runs unchanged over a disk it cannot reach itself.

| `FileSystem` | how it crosses |
| --- | --- |
| `readFile`, `writeFile`, `exists` | `$.fs.read`, `$.fs.write`, `$.fs.exists` |
| `readdir`, `readdirWithFileTypes` | `$.fs.list` |
| `stat` | `$.fs.stat` |
| `lstat` | `$.fs.list` of the parent (the entry's own kind) and `$.fs.stat` for its time |
| `mkdir`, `rm`, `cp`, `mv`, `symlink`, `readlink`, `realpath` | `$.process.run` of the command that performs it |
| `readFileBytes`, `writeFileBytes`, `appendFile` | `$.process.run` of `base64`/`cat` through a redirection, so no argument carries the bytes |
| `glob` | one `$.process.run` of `find`, then `path.matchesGlob` here |
| `resolvePath` | answered in the daemon; crosses nothing |
| `sh` (the `codemode` module) | `$.process.run` of `sh -c` |

## What the mod costs

Measured on this machine, `searchFiles` over the 14 files of `src/`, median of 5:

| | ms | capability calls |
| --- | --- | --- |
| In-process (the MCP server) | 26 | — |
| Through the daemon, answers served from `node:fs` | 156 | 73 |
| Through Claude Code, answers served on `$` | 250 | 73 |

A localhost round trip is ~2 ms and a call on `$.fs` ~1 ms, and the stdlib awaits each
call in turn — 73 calls arrived in 74 steps — so batching never engages and the cost is
linear in the number of files touched. About ten times slower on this shape of work,
and no slower at all on a call that touches one file or runs one command.

## Isolation

`globalOutbound: null` on every load, and no `nodejs_compat`. Both are ours to
set now, and both are asserted by tests rather than assumed — each one was flipped
on purpose to watch the matching test fail:

| Probe | Result |
| --- | --- |
| `fetch("https://example.com")` | refused, "not permitted ... must use capabilities" |
| `import("node:fs")` | `No such module "node:fs"` |
| `state.readFile({ path: "/etc/shadow" })` | `EACCES` — host permissions still apply |
| `sandbox.exists({ path: "/etc/passwd" })` | `false` — a separate filesystem, not a view of the host |

The third row matters most: the host is the final authority, so every capability
is auditable in one place. The fourth is the reason the sandbox filesystem is worth
having — work can happen somewhere the host never sees.

## Latency

Measured on this machine, trivial body, 8 runs, before the move to modules:

| | ms |
| --- | --- |
| Cold (first call, boots workerd) | 397 |
| Warm | 10–16 |

**Not re-measured since.** An attempt during the move to modules produced 176–5911 ms
cold and 8–32 ms warm from identical code minutes apart — the machine was loaded, and
the spread is wider than any effect worth reporting. Redo it on a quiet machine before
trusting either row.

## What is ours

| File | Lines | Role |
| --- | --- | --- |
| `src/daemon.ts` | 222 | The run protocol: suspend, hand the calls up, carry the answers down |
| `src/brokered-fs.ts` | 218 | The same `FileSystem`, over those six calls instead of a disk |
| `plugin/hooks/register.ts` | 187 | The mod: the tool, the daemon, and the six calls it answers on `$` |
| `src/filesystems.ts` | 162 | `state` on a disk or on `$`, `sandbox` in memory, `/node_modules` |
| `src/node-fs.ts` | 140 | `node:fs` behind `@cloudflare/shell`'s `FileSystem` interface |
| `src/server.ts` | 138 | YAML rendering, the always-load flag, publishing `codemode` |
| `src/broker.ts` | 122 | A capability call the host cannot answer, parked until the mod does |
| `src/gateway.js` | 114 | The sandbox module set, and the Worker Loader call |
| `src/module.ts` | 112 | Parses the agent's module, and names every fault |
| `src/executor.ts` | 103 | Miniflare lifecycle, capability bridge, timeout |
| `plugin/hooks/protocol.ts` | 55 | The shape of a run, with no `$` in it, so it can be tested |
| `src/render.ts` | 41 | What the model reads: the value as YAML, and what the code logged |
| `src/capabilities.ts` | 41 | `sh` as an MCP tool, for the MCP path |
| `src/daemon-main.ts` | 40 | Daemon entry point |
| `plugin/hooks/description.ts` | 37 | The bootstrap the description carries |
| `src/main.ts` | 10 | MCP entry point |

Everything else — the `code` tool and the types spliced into its description, and
the ~45 `state.*` operations — is Cloudflare's. The isolate itself is no longer:
`DynamicWorkerExecutor` inlines the agent's code into a method body, which a module
cannot survive, so the gateway drives the Worker Loader directly and carries the
console capture and the timeout that came with it.
