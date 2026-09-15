# Gotchas

Each of these cost real time. All verified by running them.

## workerd forbids async I/O in module global scope

A module's top level counts as global scope, and capability calls are network
calls under the hood. Error: *"Disallowed operation called within global scope.
Asynchronous I/O ... not allowed within global scope."* Everything must run
inside a handler. This is why the code body is wrapped in a function.

## `sanitizeToolName` appends an underscore to some names

Cloudflare renames capability names that collide with reserved words in other
languages: `double` → `double_`, likewise `int`, `float`, `byte`. The sandbox
then calls a name the dispatcher does not have, giving *"Tool 'double' not
found"*. Cost an hour chasing a phantom concurrency bug because a test
capability was called `double`. Checked against the 47 names now in use — `sh`
plus Cloudflare's 46 `state.*` methods — and none of them is renamed.

## `normalizeCode` only unwraps a lone `export default`

Handles: markdown fences, bare final expression, single named function
declaration, `export default <expr>` as the whole module, plain arrow function.
Does **not** handle any `export` preceded by another statement — it wraps the
lot in an arrow function, leaving illegal syntax.

## `normalizeCode` is documented but unreachable

The README says `import { normalizeCode } from "@cloudflare/codemode"`, but that
entry pulls `cloudflare:workers` and throws outside a Worker. It only works
through a hashed internal chunk. Their packaging bug, not ours.

## `@cloudflare/shell`'s ToolProvider entry is Worker-only too

Same shape, one package over. `stateToolsFromBackend` lives in
`@cloudflare/shell/workers`, which imports `@cloudflare/codemode`'s index for one
base class, and that index imports `cloudflare:workers`. In Node: *"Only URLs with
a scheme in: file, data, and node are supported by the default ESM loader. Received
protocol 'cloudflare:'"*. `src/state.ts` registers a `node:module` resolve hook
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
