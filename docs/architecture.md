# Architecture

`codemode` is an MCP server exposing a single `code` tool. An agent sends an ES
module; it runs in a sandboxed V8 isolate with no network and no process, and
reaches the outside world only through capabilities it imports by name. One of
those is a filesystem of its own, which is also where it reads what the others do.

## The path of one call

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
| `src/node-fs.ts` | 140 | `node:fs` behind `@cloudflare/shell`'s `FileSystem` interface |
| `src/server.ts` | 138 | YAML rendering, the always-load flag, publishing `codemode` |
| `src/gateway.js` | 114 | The sandbox module set, and the Worker Loader call |
| `src/module.ts` | 112 | Parses the agent's module, and names every fault |
| `src/executor.ts` | 103 | Miniflare lifecycle, capability bridge, timeout |
| `src/filesystems.ts` | 76 | `state` on the host disk, `sandbox` in memory, `/node_modules` |
| `src/capabilities.ts` | 41 | `sh` as an MCP tool |
| `src/describe.ts` | 34 | The bootstrap the description carries |
| `src/main.ts` | 10 | MCP entry point |

Everything else — the `code` tool and the types spliced into its description, and
the ~45 `state.*` operations — is Cloudflare's. The isolate itself is no longer:
`DynamicWorkerExecutor` inlines the agent's code into a method body, which a module
cannot survive, so the gateway drives the Worker Loader directly and carries the
console capture and the timeout that came with it.
