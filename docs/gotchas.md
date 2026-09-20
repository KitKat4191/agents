# Gotchas

Each of these cost real time. All verified by running them.

## workerd forbids async I/O in module global scope

A module's top level counts as global scope, and capability calls are network
calls under the hood. Error: *"Disallowed operation called within global scope.
Asynchronous I/O ... not allowed within global scope."* Everything must run
inside a handler. This is why the module exports a function rather than doing the
work at its top level.

## The rewrite's answer is what the handler returns, not what the module exports

A module that awaits at its top level is rewritten so the work runs inside a handler, and that
handler's return value is the whole answer — the isolate's entrypoint calls the default export and
never reads the module's namespace. So anything exported *above* the first await stayed at module
scope, was never named in the return, and vanished: no error, no empty value, just a missing key.
A default export above the split was worse — it was left in place while the rewrite added its own,
giving two `export default` statements and a module that does not parse.

`hoist()` now collects every export wherever it sits and binds a default from either side of the
split. `rewrite.test.ts` covers the four shapes end to end.

## A default export that is not a function fails differently once rewritten

Untouched, the isolate's entrypoint checks `typeof agent.default` and says *"the default export
must be a function"*. Rewritten, the generated handler **is** that function, so the check passes
and the module's own default is called inside it — `export default someArray` surfaced as
*"__agent is not a function"*, leaking the name of a binding the agent never wrote. The rewrite
now emits the same check against `__agent`, so both paths give the same sentence.

## Two reported byte and image failures do not reproduce

Both were logged on 2026-09-18 and neither survives a retest the following day, against the server
this tree started at 10:14 on 2026-09-19.

**`readFileBytes` answering with the char codes of `"[object Object]"`.** Round-tripped 14 bytes,
4 KiB and 61,756 bytes — the size originally reported — through both filesystems it had at the
time. Every one came back a `Uint8Array` with the length, checksum, head and tail it went in
with.

**`image()` refusing a payload past ~12 KiB with *"Invalid Base64 string"*.** A 12,308-character
payload, the exact size bisected as failing, passes the content layer now; it fails later and
accurately, on decoding, because the bytes were not an image: *"Unable to resize image … dimensions
could not be read from the file header"*.

Neither was chased to a cause. What is recorded is that the symptom is gone, so the next reader
does not spend an afternoon on it.

## A render hook may call the model, and the call costs it no budget

`$.model.complete({ model: "haiku", prompt, system, maxTokens })` is available inside a
`ui.render` hook — `$.model` reads as `never` only in an `engine.create` hook
(`NoEngineInterface`). And the budget a hook runs under stops for it, verbatim from the types:

> Each bounds the hook's OWN time: the clock stops while a `next(e)` call or any `$` call of the
> hook's is in flight (a `$.clock` wait excepted), so a slow chain beneath or a minute-long
> `$.model.complete` costs it nothing.

What it must not do is *await* the call: `ui.render` is cached per (props, viewport width), so a
terminal resize would re-run every completion, and the first paint would wait on all of them. The
request goes out detached and the row is repainted when it lands.

## A hook on a `$` call returns `{ value }`, not the value

`on("model.complete", () => "text")` is refused — *"returned something that is not a result
object"*. The result of a call on `$` as its hooks see it is `ValueOrDeny`: `{ value }` or
`{ deny }`. The result *type* (`OpValueOf["model.complete"]` is `string`) is what goes inside
`value`, which is what makes the mistake easy.

## A `Button` in a transcript row is pressable, and a click is enough

`Button` is in the terminal element table and works in a `ToolUse` row drawn by a render hook:
*"a click, a `hotkey`, the chord for its `action`, or Enter under the focus raises `ui.press`"*.
A `hotkey` only works where the site honours one (the `AbovePrompt` band), so in a transcript row
the click is the way in. `$.ui.press({ plugin, key })` presses one from a test.

State is the plugin's own problem: a press must record its choice somewhere the next render reads,
and a module-level map keyed by `tool_use_id` grows for the session unless it is bounded. The
engine's own answer is a `Client`, below.

## A `Client` is the engine's own state, and it cannot draw an image

`Client` mounts a second module of the plugin as a live instance with `surface.state` /
`setState`, kept across redraws *"while a `Client` under this key stays in the tree"* and dropped
with it — so nothing leaks, and `setState` repaints one instance where `$.ui.invalidate` throws
away every cached render answer in the session.

Two things it cannot do. `ClientElements` is `Omit<Elements['terminal'], 'Client' | 'Raster' |
'Image'>`, so result parts that are images cannot move inside one. And it cannot change what the
*engine* draws, so the row's header stays with the hook either way.

## A part the renderer refuses costs the whole row, not the part

`Code` with `format: "diff"` refuses a hunk whose header does not count its lines, and a refused
tree takes the row with it: *"codemode: ui.render (ToolUse) refused: Code source is not a unified
diff … the engine drew its own"*. The module, the other exports and the results all vanish over
one bad header.

A module's output is agent-written, so anything handed to a strict element is checked first —
`counts()` in `draw.tsx` tallies each hunk against its header and falls back to plain text. The
same reasoning is why `sourceLimit` exists.

## A script in scratch cannot import the project's dependencies

Node resolves a bare specifier by walking up from the script's own directory, never from the
working directory. Scratch sits under the system temp directory, so a module written there and
run with `node` fails with `ERR_MODULE_NOT_FOUND` however `cwd` is set.

Verified with identical bytes in two places and the same `cwd`: the copy under the project
resolved `codemode-sandbox` and printed its 46 method names, the copy in scratch did not. Scratch
is for data and for scripts that stand alone; one that needs the project's dependencies belongs in
the project.

## A capability the description does not name is a capability that does not exist

An audited 114-call session made 92 `sh` calls, none through the host filesystem and three
through the in-memory one, all inside its first three minutes. It composed a twenty-line Node
script into a heredoc to write files the filesystem capability could have written, and then
reported that codemode should grow a capability for reaching the host disk — which was installed,
loaded, and listed in the output of its own first call.

Discovery was not the failure: the session read the module list first, exactly as instructed.
`describe.ts` named the in-memory filesystem three times and the host one never, put that one's
five signatures in the block a reader skims, and recommended `replaceInFile` without saying which
module it came from. There is one filesystem now, so there is nothing left to name wrongly, but
the lesson outlives the fix: what the bootstrap does not name is not found, however discoverable
it is.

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

## Top-level `await` is fine; asynchronous I/O in module scope is not

The two were conflated for a while. workerd allows top-level `await`: a module
that opens `const value = await Promise.resolve(7)` evaluates and runs. What it
refuses is asynchronous I/O in module scope, and a capability call is one, since
each crosses to the host as a `fetch`. So this fails and always will:

```js
import { readFile } from "state";

const text = await readFile({ path: "/etc/hostname" });   // Disallowed operation
```

Moving the agent's module behind `await import("./main.js")` *inside* the handler
changes nothing — measured, identical either way — and costs the stack trace: the
static import names `main.js:3:20`, the dynamic one reports the bare message. The
`new_module_registry` compatibility flag cannot be tried from here at all; workerd
refuses it without `--experimental` on its command line, which Miniflare does not
pass.

The parser used to reject top-level `await` outright, which cost the agent every
legitimate use of it. It no longer does: the runtime refuses the I/O case on its
own, and names the line while doing it.

## `node:fs` appears in the sandbox at compatibility date 2025-12-01

With `nodejs_compat`, `import("node:fs")` answers *"No such module"* at 2025-06-01
and 2025-09-01, and returns a working module from 2025-12-01 on. The inner worker
is loaded with no `nodejs_compat` at all, which closes it at every date — but the
flag is one line away from being added back for something that looks harmless, so
the isolation test exists to catch that.

## `@cloudflare/shell`'s ToolProvider entry is Worker-only too

Same shape, one package over. `stateToolsFromBackend` lives in
`@cloudflare/shell/workers`, which imports `@cloudflare/codemode`'s index for one
base class, and that index imports `cloudflare:workers`. In Node: *"Only URLs with
a scheme in: file, data, and node are supported by the default ESM loader. Received
protocol 'cloudflare:'"*. `src/codemode.ts` registers a `node:module` resolve hook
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

## A hooks module's `$` may not cross an import

`claude plugin validate` refuses a module that passes `$` to a function in another file:

> `$` is followed only into a function declared in this same file, never across an import;
> `$` is always spelled `$.noun.event(...)` at the call site

The host reads each module statically to know what a plugin uses — `validate` prints that
reading, which is the plugin's whole reach in one list — and it can only do that when every
call site is literal in the file that holds `$`. A helper in another file taking `$` as a
parameter loads as nothing: no hooks register, the plugin is silently inert, and the only
symptom is that the tool never appears. So everything touching `$` lives in `register.ts`,
and what is left over — the protocol, the address path — is pure and testable.

## `$.store` is the plugin's, not the session's

It is documented as "kept between sessions", and that is the whole of the hazard: two
sessions of the same plugin read and write the same keys. Keying the daemon's address as
`address` meant a second session found the first's daemon, health-checked it, reused it —
and killed it at its own `session.end`, in the middle of the first session's work. Found by
running it: a headless session ended and this session's daemon went with it.

Sharing was wrong even where it worked, because a daemon's scratch and declarations are
named for its own process, so two sessions sharing one share both. The key is
`address:<session id>` now, and `session.end` carries the ending session's own id.

## `claude plugin test` and `validate` are not in `--help`

`claude plugin --help` lists neither, and `claude plugin test` answers `unknown command`
without `CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1`. Both exist:

```sh
CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1 claude plugin validate packages/codemode-claude-plugin
CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1 claude plugin test packages/codemode-claude-plugin
```

`test` runs every `*.test.ts` **under the directory it is given**, in an environment like
the one hooks run in — no `node:test`, no `node:assert`, no Node at all — and that directory
must be the plugin root (it looks for `hooks/hooks.json` there). A package whose Node tests sit
beside the plugin cannot satisfy both runners, which is one of the reasons the plugin is a package
of its own.

## A registered tool's result is a string or a content array, never `{ content }`

`$.tool.register` gives the model `mcp__<plugin>__<name>`, and a `tool.call` hook serves it.
Answering with MCP's own shape fails at the far end, as the model reading:

> the response from `mcp__smoke__ping` doesn't match its declared output shape ... neither a
> string, array, nor undefined

`{ result: [{ type: "text", text }] }` is right. A failure is `{ deny: text }`, which the
model receives as an error result.

## `$.fs` does not name a symlink

`$.fs.list` and `$.fs.stat` answer `file`, `dir` or `other`, where `@cloudflare/shell`'s
`FileSystem` wants `file`, `directory` or `symlink`. Anything that is neither a file nor a
directory reads as a symlink, which is what it is wherever the distinction is load-bearing.
`$.fs.stat` follows links, so `lstat` reads the entry's own kind from a listing of its
parent instead.

## Miniflare's Images binding resizes and rotates, and ignores the rest in silence

`env.IMAGES` exists locally and `imagesLocalFetcher` backs it with `sharp` — no account, no
network — but `runTransform` applies exactly two fields:

```js
if (transform.rotate !== undefined) transformer.rotate(transform.rotate);
if (transform.width !== undefined || transform.height !== undefined) {
	transformer.resize(transform.width || null, transform.height || null, { fit: "contain" });
}
```

`fit` is hardcoded to `"contain"`, so a `fit: "crop"` came back letterboxed rather than cropped.
`gravity`, `blur`, `sharpen`, `brightness`, `contrast`, `gamma`, `saturation`, `background`,
`border`, `flip` and `trim` are all parsed, validated, then dropped without a word. `info` is
complete; `image/gif` output is refused outright. Built as a capability and dropped again: the
declarations would have promised Cloudflare's whole vocabulary and delivered two fields of it,
which is worse than not having it. `convert` over `sh` does the job and says so when it cannot.

The binding also cannot be handed to the isolate — `LOADER.load({ env })` answers *"Could not
serialize object of type \"ImagesBindingImpl\""* — so it can only be served from the host, through
`getImagesBinding(name)`, which takes the binding's name and throws *"No Images binding named
undefined"* without it.

## workerd refuses a module path that climbs out of its own directory

Miniflare passes the script to workerd as a path relative to where it runs, and workerd rejects one
that escapes: `can't use ".." to break out of starting directory`, surfacing as
`MiniflareCoreError [ERR_RUNTIME_FAILURE]`. It appeared the moment the gateway bundle moved into a
package of its own, because the caller then ran somewhere else. `modulesRoot`, set to the bundle's
own directory, is the fix.

## A render tree's children sit beside its props, and are a list

`Text` takes colours and styles and nothing else, so `{ type: "Text", props: { children } }` is
refused with *"Text prop \"children\" is not allowed"*, and a bare string is refused with *"Text
children is a string"*. The shape is `{ type, props?, children? }` with `children` a list — which
is what JSX through `h` builds, and why writing the tree by hand is the slower road.

## What a render hook cannot see, it cannot fix

A `ToolUse` hook receives `tool_use_id`, `tool`, `input`, `isRunning`, `isErrored`,
`isInterrupted` — the model's input, not the tool's result, and nothing the engine drew before the
hook ran. Drawing a better row is possible; drawing one from the tool's output is not.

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
any classic hook runs. **It was irreducible until function hooks**: a `ui.render` hook on
`ToolUse` draws the row itself, which is what `codemode-claude-plugin` now exists for. The `systemMessage` block is the workaround,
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
