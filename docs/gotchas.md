# Gotchas

Each of these cost real time. All verified by running them.

## workerd forbids async I/O in module global scope

A module's top level counts as global scope, and capability calls are network
calls under the hood. Error: *"Disallowed operation called within global scope.
Asynchronous I/O ... not allowed within global scope."* Everything must run
inside a handler. This is why the module exports a function rather than doing the
work at its top level.

## A capability method is now an export name, so it must be an identifier

`state.*` methods reach the sandbox as `export const <name> = ...`, so a name that
is not a valid JavaScript identifier cannot be exported at all; the gateway skips
those rather than emit a module that will not parse. Checked against the 47 names
in use — `sh` plus Cloudflare's 46 `state.*` methods — and every one is a plain
camelCase identifier.

The older hazard here was Cloudflare's `sanitizeToolName`, which renames names that
collide with reserved words in other languages: `double` → `double_`, likewise
`int`, `float`, `byte`. The sandbox then called a name the dispatcher did not have,
giving *"Tool 'double' not found"* — an hour lost to a phantom concurrency bug
because a test capability was called `double`. That path went with
`DynamicWorkerExecutor`; names now pass through untouched.

## A Worker Loader module name must end in `.js`, or carry its type

`modules: { state: "export const glob = ..." }` is refused with *"Module name must
end with '.js' or '.py' (or the content must be an object indicating the type
explicitly)"*. The object form is `{ js: source }` — not `{ esModule: source }`,
which fails differently: *"Each module must contain exactly one of 'js', 'cjs',
'text', 'data', 'json', 'py', or 'wasm'"*. Bare capability names like `state` only
work because every module is written in the object form.

## Every load failure is the same four words

A syntax error, an unknown specifier, an export that does not exist, a top-level
`await` — workerd reports all of them as `Failed to start Worker:` and nothing
else. No line, no name, no cause. `src/module.ts` parses the module with acorn and
names each of those faults before the loader ever sees it; without that pass the
tool is close to unusable when the model gets something slightly wrong.

## Top-level `await` cannot be rescued by a dynamic import

Module top level is global scope, so a capability call there is refused. Moving
the agent's module behind `await import("./main.js")` *inside* the handler looks
like it should fix that, and does not: *"Disallowed operation called within global
scope"* again, evaluated lazily or not. Tested both ways.

## `node:fs` appears in the sandbox at compatibility date 2025-12-01

With `nodejs_compat`, `import("node:fs")` answers *"No such module"* at 2025-06-01
and 2025-09-01, and returns a working module from 2025-12-01 on. The inner worker
is loaded with no `nodejs_compat` at all, which closes it at every date — but the
flag is one line away from being added back for something that looks harmless, so
the isolation test exists to catch that.

## `codeMcpServer` hands out its generated types only through the description

It builds a TypeScript declaration from the inner MCP server's tools and returns it
nowhere — the single exit is `description.replace("{{types}}", types)`. To file those
declarations on the sandbox filesystem instead, pass `"{{types}}"` as the whole
description, read the registered tool's `description` back, then `update()` it to the
real one. Their generator, no reimplementation, one odd-looking argument.

## `@cloudflare/shell`'s ToolProvider entry is Worker-only too

Same shape, one package over. `stateToolsFromBackend` lives in
`@cloudflare/shell/workers`, which imports `@cloudflare/codemode`'s index for one
base class, and that index imports `cloudflare:workers`. In Node: *"Only URLs with
a scheme in: file, data, and node are supported by the default ESM loader. Received
protocol 'cloudflare:'"*. `src/filesystems.ts` registers a `node:module` resolve hook
pointing the specifier at a data-URL module.

Two things that cost a run each. The stand-in must export `WorkerEntrypoint` as well
as `DurableObject` and `RpcTarget` — a second, differently hashed chunk imports it,
and a missing export fails at link time with a `SyntaxError`, not where the import is
written. And the hook has to be registered before the specifier is resolved, which
static imports cannot do: ESM resolves the whole graph before evaluating any of it.
Hence the two dynamic imports.

## `cpuMs` is a no-op locally

The docs offer `limits: { cpuMs }`. Open-source workerd accepts it silently and
never fires — it is absent from `workerd.capnp`. An infinite loop runs forever
and wedges the runtime. Recovery is `dispose()` then recreate, measured at about
82 ms. `Sandbox` disposes on any dispatch failure.

## `@cfworker/json-schema` is a real, undeclared dependency

An undeclared peer of the MCP SDK. It was removed once and appeared to work,
because a sibling package in the old workspace still provided it through
hoisting. A clean install failed immediately. The verification was invalid, not
the conclusion — beware of this shape of false negative.

## Nothing can prettify an MCP tool call in the terminal

Exhaustively tested, all empirically:

| Lever | Result |
| --- | --- |
| PreToolUse `systemMessage` | **Works.** Formatted block under the call |
| Tool `title` | **Works.** Controls the header text |
| PreToolUse `updatedInput` | Changes execution, not display |
| MCP `_meta` | Only three `anthropic/` keys exist; none affect display |
| Tool `annotations` | No visible effect, `destructiveHint` included |
| `MessageDisplay` hook | Captured 8 batches, all prose, never a tool call |
| Ctrl+O / `viewMode: verbose` | Same escaped string, just expanded |
| Any setting | None exists |

The escaped one-line argument is rendered from the model's original input before
any hook runs. It is irreducible. The `systemMessage` block is the workaround,
and it costs nothing in context because hook output does not reach the model
(confirmed: transcript `hook_additional_context` entries come only from
`PreToolUse:Bash` plugin hooks, never from this one).

## Auto-mode rules do reach inside the code tool

Tested: `rm` inside the sandboxed code was blocked by the classifier, and
`trash` was allowed. So `hard_deny` rules survive the move off Bash. What does
**not** survive is `PreToolUse:Bash` hooks, which match by tool name — those
advisory nudges are simply gone.

## oxfmt rewrites escape sequences into raw control bytes

`\u001b` in a string literal becomes a literal ESC byte in the source file.
This silently broke a test. Build control characters with
`String.fromCodePoint` so no escape literal exists for the formatter to touch.

## Reserved for the statusline package (now in the dotfiles repo)

A status line command that exits non-zero renders blank. A trailing
`[[ -n "$x" ]] && printf ...` makes the test's exit code the script's, so the
line vanished whenever there was nothing to print.
