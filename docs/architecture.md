# Architecture

One `code` tool. An agent sends an ES module; it runs in a sandboxed V8 isolate with no network
and no process, and reaches the outside world only through capabilities it imports by name. One
of those is a filesystem of its own, which is also where it reads what the others do.

Three packages, each with one job:

| | |
| --- | --- |
| `packages/codemode-sandbox` | The isolate and what it may reach: the workerd runtime, the capability providers, the declarations, and the parser that names a fault before workerd swallows it. Knows nothing of MCP or Claude Code. |
| `packages/codemode-mcp` | The MCP server: the `code` tool, its description, the shell capability, the YAML the model reads. Runs the code. |
| `packages/codemode-claude-plugin` | The Claude Code plugin: its manifest registers the MCP server, its hooks module draws the tool's row. Runs no code of its own. |

## The path of one call

1. **Agent emits** `mcp__plugin_codemode_codemode__code` with a `code` string.
2. **Claude Code checks it.** The auto-mode classifier reads the code text and applies the user's
   `hard_deny` rules (verified: an `rm` inside the code is blocked).
3. **The mod draws the row.** A `ui.render` hook on `ToolUse` puts the module in the transcript in
   place of one escaped line. It sees the call; it does not serve it.
4. **Over stdio** to the server process (`codemode-mcp/src/main.ts`, Node).
5. **`codeMcpServer`** (Cloudflare's) owns the `code` tool. It discovered `sh`
   from an inner MCP server and generated a TypeScript declaration from its JSON
   schema; that text was filed on the sandbox filesystem rather than left in the
   description, which is 1.7 KB of bootstrap and no declarations at all. It calls
   `executor.execute(code, providers)`.
6. **`Sandbox`** (`codemode-sandbox/src/executor.ts`, ours) prepends the providers it was
   configured with — `state`, which `codeMcpServer` knows nothing about — parses
   the module with acorn (`codemode-sandbox/src/module.ts`) and refuses anything workerd would
   report only as `Failed to start Worker:`. It POSTs the module to a long-lived
   Miniflare instance, which runs the `workerd` binary as a child process.
7. **The gateway** (`codemode-sandbox/src/gateway.js`, bundled into `dist/`) runs inside workerd.
   It writes one module per capability, puts the agent's module beside them as
   `main.js`, and loads the set into a fresh isolate through the Worker Loader
   binding.
8. **The code runs.** The entry module imports `main.js` and calls its default
   export. A capability call crosses out of the isolate, out of workerd, and
   lands in `Sandbox#serve`, which runs the real Node function and returns JSON.
   The isolate's promise resolves.
9. **Back up** as `{ result, logs }`, through the gateway, to the MCP response.

Four processes deep: Claude Code, the Node server, workerd, and the isolate
inside it.

## What the mod does

`codemode-claude-plugin` is one hook:

```ts
on("ui.render", { component: "ToolUse", props: { tool } }, ($, e, next) => …)
```

`gotchas.md` records an exhaustive search for a way to make a `code` call readable in the
transcript, ending in "the escaped one-line argument is irreducible". It was irreducible because
everything that could change it ran after the row had been built from the model's input. A render
hook runs at the drawing, so the row is composed here instead.

Nothing draws a row's own chrome: the surface's element table is eleven primitives with no row
frame, and `next()` hands back `{ type: "engine", ref }`, an opaque placeholder the engine fills
with its whole `ToolUse` component — placeable, never splittable. So the hook keeps the engine's
row and changes what it is given: `input` cut down to the line count, `output` withheld. Under it
go the module, highlighted as TypeScript with a line gutter, and then the result, which the hook
draws itself because withholding it is the only way to put anything above it.

The result block declares no language. It is the tool's YAML, but its values carry arbitrary text,
and highlighting it as YAML recoloured a fetched page's `# heading` as a comment.

The drawing is per call and opt-in: the tool's `showCode` argument asks for it, and a call that
omits it keeps the engine's one-line row. So the model spends the transcript's room on the modules
worth reading rather than on every call.

`claude plugin validate` prints the whole of what the plugin may do, which is the point of keeping
it this small:

```
hooks: ui.render{component=ToolUse, props has {tool=mcp__plugin_codemode_codemode__code}}
calls: $.ui.resolve
```

The hooks module does not register the tool, run the code, or reach a disk — the manifest's
`mcpServers` brings the server that does, resolved from `${CLAUDE_PLUGIN_ROOT}` so one
`--plugin-dir` carries both halves. **An earlier version of the hooks module did all three** —
`decisions.md` records what that cost and why it went.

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
| `codemode-sandbox/src/node-fs.ts` | 140 | `node:fs` behind `@cloudflare/shell`'s `FileSystem` interface |
| `codemode-mcp/src/server.ts` | 137 | YAML rendering, the always-load flag, publishing `codemode` |
| `codemode-sandbox/src/gateway.js` | 114 | The sandbox module set, and the Worker Loader call |
| `codemode-sandbox/src/module.ts` | 112 | Parses the agent's module, and names every fault |
| `codemode-sandbox/src/executor.ts` | 108 | Miniflare lifecycle, capability bridge, timeout |
| `codemode-sandbox/src/filesystems.ts` | 101 | `state` on the host disk, `sandbox` in memory, `/node_modules` |
| `codemode-claude-plugin/hooks/register.tsx` | 44 | The mod: the tool's row, drawn |
| `codemode-mcp/src/capabilities.ts` | 41 | `sh` as an MCP tool |
| `codemode-mcp/src/describe.ts` | 37 | The bootstrap the description carries |
| `codemode-sandbox/src/index.ts` | 10 | What a front end may import |
| `codemode-mcp/src/main.ts` | 9 | MCP entry point |

Everything else — the `code` tool and the types spliced into its description, and
the ~45 `state.*` operations — is Cloudflare's. The isolate itself is no longer:
`DynamicWorkerExecutor` inlines the agent's code into a method body, which a module
cannot survive, so the gateway drives the Worker Loader directly and carries the
console capture and the timeout that came with it.
