# Architecture

`codemode` is an MCP server exposing a single `code` tool. An agent sends
JavaScript; it runs in a sandboxed V8 isolate with no filesystem, no network and
no process, and reaches the outside world only through host capabilities.

## The path of one call

1. **Agent emits** `mcp__codemode__code` with a `code` string.
2. **Claude Code checks it.** The auto-mode classifier reads the code text and
   applies the user's `hard_deny` rules (verified: an `rm` inside the code is
   blocked). A `PreToolUse` hook then runs `preview.ts`, which formats the code
   with oxfmt and returns it as `systemMessage` for the terminal. Display only —
   it never enters the model's context.
3. **Over stdio** to the server process (`src/main.ts`, Node).
4. **`codeMcpServer`** (Cloudflare's) owns the `code` tool. It discovered `sh`
   from an inner MCP server, generated a TypeScript declaration from its JSON
   schema, and spliced it into the description at `{{types}}`; the `state.*`
   declarations beside it are Cloudflare's own `STATE_TYPES`. It calls
   `executor.execute(code, providers)`.
5. **`Sandbox`** (`src/executor.ts`, ours) prepends the providers it was
   configured with — `state`, which `codeMcpServer` knows nothing about — and
   POSTs the code to a long-lived Miniflare instance, which runs the `workerd`
   binary as a child process.
6. **The gateway** (`src/gateway.js`, bundled into `dist/`) runs inside workerd.
   It builds one stub per capability and hands them to Cloudflare's
   `DynamicWorkerExecutor`, which normalises the code and loads it into a fresh
   isolate via the Worker Loader binding.
7. **The code runs.** A capability call crosses out of the isolate, out of
   workerd, and lands in `Sandbox#serve`, which runs the real Node function and
   returns JSON. The isolate's promise resolves.
8. **Back up** as `{ result, logs }`, through the gateway, to the MCP response.

Four processes deep: Claude Code, the Node server, workerd, and the isolate
inside it.

## Isolation

`globalOutbound: null` on every load. Asserted by tests, not assumed:

| Probe | Result |
| --- | --- |
| `fetch("https://example.com")` | refused, "not permitted ... must use capabilities" |
| `import("node:fs")` | `No such module "node:fs"` |
| `state.readFile({ path: "/etc/shadow" })` | `EACCES` — host permissions still apply |

The last row matters most: the host is the final authority, so every capability
is auditable in one place.

## Latency

Measured on this machine, trivial body, 8 runs:

| | ms |
| --- | --- |
| Cold (first call, boots workerd) | 397 |
| Warm | 10–16 |

## What is ours

| File | Lines | Role |
| --- | --- | --- |
| `src/node-fs.ts` | 140 | `node:fs` behind `@cloudflare/shell`'s `FileSystem` interface |
| `src/server.ts` | 116 | YAML rendering, the always-load flag, the image probe |
| `src/executor.ts` | 96 | Miniflare lifecycle, capability bridge, timeout |
| `src/preview.ts` | 59 | PreToolUse hook, formats code for the terminal |
| `src/capabilities.ts` | 41 | `sh` as an MCP tool |
| `src/gateway.js` | 37 | Thin wrapper over `DynamicWorkerExecutor` |
| `src/state.ts` | 33 | `state.*` bound to the host disk |
| `src/describe.ts` | 23 | Prose around `{{types}}` and `{{example}}` |
| `src/main.ts` | 10 | MCP entry point |

Everything else — code normalisation, the isolate, RPC dispatch, console
capture, network isolation, and the ~45 `state.*` operations — is Cloudflare's.
