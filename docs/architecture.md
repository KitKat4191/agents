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
4. **`codeMcpServer`** (Cloudflare's) owns the `code` tool. It discovered the
   four capabilities from an inner MCP server, generated TypeScript declarations
   from their JSON schemas, and spliced them into the description at
   `{{types}}`. It calls `executor.execute(code, providers)`.
5. **`Sandbox`** (`src/executor.ts`, ours) POSTs the code to a long-lived
   Miniflare instance, which runs the `workerd` binary as a child process.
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
| `codemode.readFile("/etc/shadow")` | `EACCES` — host permissions still apply |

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
| `src/executor.ts` | 94 | Miniflare lifecycle, capability bridge, timeout |
| `src/capabilities.ts` | 68 | The four host functions as MCP tools |
| `src/preview.ts` | 59 | PreToolUse hook, formats code for the terminal |
| `src/gateway.js` | 36 | Thin wrapper over `DynamicWorkerExecutor` |
| `src/main.ts` | 15 | MCP entry point |
| `src/describe.ts` | 15 | Prose around `{{types}}` and `{{example}}` |

Everything else — code normalisation, the isolate, RPC dispatch, console
capture, network isolation — is Cloudflare's.
