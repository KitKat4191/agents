# Architecture

One `code` tool. An agent sends an ES module; it runs in a sandboxed V8 isolate with no process
of its own, reaching the host only through capabilities it imports by name and the network only
through workerd's own outbound. One of those capabilities is a filesystem of its own, which is
also where it reads what the others do.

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
5. **`codeServer`** (`codemode-mcp/src/server.ts`, ours) owns the `code` tool: the
   description, the schema, the always-load flag, and the handler. Every capability's
   declarations are filed on the sandbox filesystem rather than left in the description,
   which is 1.7 KB of bootstrap and no declarations at all. It calls
   `executor.execute(code, [shell], args)` and turns what comes back into content parts.
6. **`Sandbox`** (`codemode-sandbox/src/executor.ts`, ours) takes each call in turn,
   prepends the providers it was configured with — `fs` — parses
   the module with acorn (`codemode-sandbox/src/module.ts`) and refuses anything workerd would
   report only as `Failed to start Worker:`. It POSTs the module to a long-lived
   Miniflare instance, which runs the `workerd` binary as a child process.
7. **The gateway** (`codemode-sandbox/src/gateway/`, bundled into `dist/`) runs inside workerd.
   It assembles the isolate's module map: the modules under `src/gateway/isolate/`, inlined as
   text at build time; one generated module per capability under `virtual:<name>`;
   `virtual:arguments` and `virtual:content` as literal modules rather than dispatch proxies;
   and the agent's module beside them as `main.js`. The set is loaded into a fresh isolate
   through the Worker Loader binding.
8. **The code runs.** The entry module imports `main.js` and calls its default
   export. A capability call crosses out of the isolate, out of workerd, and
   lands in `Sandbox#serve`, which runs the real Node function and returns JSON.
   The isolate's promise resolves.
9. **Back up** as `{ result, logs }`, through the gateway, to the MCP response — where each
   export the module tagged leaves as its own content part.

Four processes deep: Claude Code, the Node server, workerd, and the isolate
inside it.

## What a call may import

Every module is named `virtual:*`, and the name says these are host bindings rather than files:

| | |
| --- | --- |
| `virtual:fs` | the filesystem, under the permissions of whoever runs the server |
| `virtual:codemode` | `sh` on the same machine, for what the filesystem cannot do |
| `virtual:arguments` | what the call passed, over `cwd`, `home`, `platform` and `scratch` given to every call |
| `virtual:content` | `code`, `diff`, `markdown`, `text`, `image` — tags, not calls |
| `responses.js` | not imported by a module: what turns an exported `Response` into its tag |

The last two are written out as plain modules: arguments as constants, tags as pure functions that
wrap a value in `{ "codemode/content": kind, value }`. Nothing crosses to the host for either.

A module's top level may `await`, including on a capability. `module.ts` rewrites such a module so
the work runs inside the handler — workerd refuses asynchronous I/O in module scope however the
module is reached, and that rewrite is the only thing that answers it. Imports stay where they are
and every other line keeps its number, so a stack trace still names what the agent wrote.

## How a result comes back

A module answers with what it exports, or with what its default export returns, and those are not
the same thing — the rewrite wraps named exports in a `codemode/exports` marker so the host can
tell `export const a = 1` from a default export that returned `{ a: 1 }`. `Sandbox.execute`
unwraps it and reports `exports: true` instead, so the marker never leaves the sandbox package.

**Every export leaves as its own part**, named and encoded as what it is on its own: an image as a
real MCP image part, a diff as a diff, a string as its text, anything else as YAML. Bundling them
into one YAML object lost both halves of that — a reader could not tell which value was which, and
a string export came back folded by YAML rather than as the string it was. The response budget is
spent across them in order, so a result as a whole costs what it always did.

A call's timing rides in the first part's `_meta` as `codemode/timing`. Only the host can take it
apart: it parses the module, waits on the isolate, and serves every capability the isolate calls
back for, so `{ prepared, host, total }` is three numbers no one else holds. `_meta` never reaches
the model, so the row can price a call without the answer paying for the sentence.

An export can carry its own kind without the module saying so, but only where that is a fact rather
than a resemblance. A `Response` is tagged in the sandbox from the `content-type` it was served
with — the last place that header still exists, since past there a body is a string like any other.
Bytes and a unified diff are recognised on the host, by an image signature and by hunk headers,
because neither ever had a content type to carry. Nothing reads prose and decides what it looks
like: that guess is what once recoloured a fetched page's `# heading` as a comment. A module's own
tag is final, and a `Response` inside one fills it in rather than replacing it.

Each part is preceded by a label part — `[patch — diff, 3 lines]` — because parts are drawn apart
but **read together**: a model sees one part's text run into the next, and `_meta` is invisible to
it. Every label past the first begins with a newline for the same reason: a value that does not end
in one, which most exports do not, would otherwise weld itself to the label after it. The newline
goes on the label rather than the value, so a string export stays exactly as the module wrote it.
The row skips those labels, having named each block from `codemode/name` already.

## What the mod does

`codemode-claude-plugin` is two hooks, because a tool row has two render sites:

```ts
on("ui.render", { component: "ToolGroup" }, …)                          // collapsed
on("ui.render", { component: "ToolUse", props: { tool } }, …)           // expanded
```

Collapsed, `ToolGroup` draws one line naming the server and a count, and `ToolUse` never renders —
across 21 group renders it fired zero times. Expanded (ctrl+o, `--verbose`), each call draws as its
own `ToolUse` row. A rewrite of `ToolGroup.calls` is **ignored**, silently: `isExpanded` is, in the
type's own words, "the one prop of the three a rewrite changes on the screen". So the group's hook
adds each call's phrase under the engine's own line, and the row's hook does everything else.

The header is `tool`, which the engine prints as given — `code · Reading a file · 2ms · 2k
tokens` — and `input` is emptied. `input` is drawn an entry at a time as `key: value`, so a
label put there arrives with its key in front of it (`code(summary: "…")`); no key is special,
`summary` included.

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

Each part is drawn as what it says it is: a tagged language through the highlighter, a diff through
`Code`'s own `format: "diff"`, an image through `Image` where the surface has one, a failure in
red, and text as text — markup inside a text part is its content, not its form. Only an untagged
text part is still guessed at, and only for JSON, because its values carry arbitrary text and
highlighting it as YAML once recoloured a fetched page's `# heading` as a comment.

A diff is counted before it is drawn. `Code` refuses a hunk whose header does not match its lines,
and a refused tree costs the whole row rather than the block, so a module's output — which is
agent-written and may be malformed — is checked and falls back to plain text.

**Nothing asks the call to name itself.** The row's phrase comes from `$.model.complete` reading
the module: asked for once per call, detached, with the row drawing `Thinking…` until it lands. A
hook's budget clock stops for a `$` call, so the completion costs the render nothing; waiting on it
would cost the first paint everything, and a resize would ask again.

The drawing is per call and on by default, and a `Button` at the foot of the row swaps it:
`show raw` puts the result as the model read it in place of the highlighted pair, `show module`
brings the pair back. The header is the row's own either way — the escaped argument is what a
press is for getting away from, not back to. Every row draws its module, and what the person chose instead
is kept per row in a bounded map — a `Client` would own that state properly, at the cost of an
instance per drawn row and no images inside it (`gotchas.md`).

`claude plugin validate` prints the whole of what the plugin may do, which is the point of keeping
it this small:

```
hooks: ui.render{component=ToolGroup}, ui.render{component=ToolUse, props has {tool=mcp__plugin_codemode_codemode__code}}
calls: $.model.complete (via phraseOf), $.ui.invalidate, $.ui.resolve
```

The hooks module does not register the tool, run the code, or reach a disk — the manifest's
`mcpServers` brings the server that does, resolved from `${CLAUDE_PLUGIN_ROOT}` so one
`--plugin-dir` carries both halves. **An earlier version of the hooks module did all three** —
`decisions.md` records what that cost and why it went.

## Isolation

`globalOutbound` is left undefined on every load, so the runtime's own outbound answers a
`fetch`, and `nodejs_compat` is off. Both are ours to set, and what they allow is asserted by
tests rather than assumed:

| Probe | Result |
| --- | --- |
| `fetch(...)` | reaches it — workerd fetches, and the isolate opens no socket of its own |
| `import("node:fs")` | `No such module "node:fs"` |
| `readFile({ path: "/etc/shadow" })` | `EACCES` — host permissions still apply |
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
| `codemode-sandbox/src/module.ts` | 294 | Parses the agent's module, rewrites it, and names every fault |
| `codemode-claude-plugin/hooks/draw.tsx` | 256 | What a row draws: the module, the parts, the raw pair |
| `codemode-mcp/src/content.ts` | 253 | A result's exports and logs, as one content part each |
| `codemode-claude-plugin/hooks/register.tsx` | 217 | The mod: the tool's row, drawn |
| `codemode-sandbox/src/executor.ts` | 196 | Miniflare lifecycle, capability bridge, timeout, timing |
| `codemode-sandbox/src/node-fs.ts` | 140 | `node:fs` behind `@cloudflare/shell`'s `FileSystem` interface |
| `codemode-sandbox/src/filesystems.ts` | 131 | The filesystem, the scratch directory, and the declarations |
| `codemode-claude-plugin/hooks/summarise.ts` | 86 | The phrase naming a row, asked for once and answered later |
| `codemode-sandbox/src/gateway/index.js` | 72 | The isolate's module map, and the Worker Loader call |
| `codemode-sandbox/src/gateway/isolate/responses.js` | 68 | A fetched `Response`, tagged by what it was served as |
| `codemode-sandbox/src/shell.ts` | 67 | `sh` as a provider, and the declarations for it |
| `codemode-mcp/src/server.ts` | 64 | The `code` tool: description, schema, handler |
| `codemode-mcp/src/describe.ts` | 50 | The bootstrap the description carries |
| `codemode-sandbox/src/codec.ts` | 44 | Bytes across the host bridge, which JSON alone loses |
| `codemode-sandbox/src/gateway/generate.js` | 43 | The modules that cannot exist before the call does |
| `codemode-mcp/src/reading.ts` | 41 | Reading a result back: its answer, its exports, its timing |
| `codemode-sandbox/src/gateway/isolate/executor.js` | 35 | The isolate's entrypoint: calls, tags, captures logs |
| `codemode-claude-plugin/hooks/bounded.ts` | 32 | A map that forgets, for state a session would otherwise grow |
| `codemode-sandbox/src/codemode.ts` | 24 | The one import of Cloudflare's packages, past the shim |
| `codemode-sandbox/src/index.ts` | 14 | What a front end may import |
| `codemode-sandbox/src/exportable.ts` | 11 | The one identifier check both generators use |
| `codemode-sandbox/src/gateway/isolate/content.js` | 11 | What a module says it is returning |
| `codemode-mcp/src/main.ts` | 9 | MCP entry point |
| `codemode-sandbox/src/bytes.ts` | 8 | The host's half of the codec |
| `codemode-sandbox/src/gateway/isolate/bytes.js` | 6 | The isolate's half of the codec |

What is left of Cloudflare's is the ~45 `state.*` operations, `resolveProvider`, and the
truncation the budget is made of. The isolate itself is not:
`DynamicWorkerExecutor` inlines the agent's code into a method body, which a module
cannot survive, so the gateway drives the Worker Loader directly and carries the
console capture and the timeout that came with it.
