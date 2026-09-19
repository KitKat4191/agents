# Issues

Open problems and friction in what this repo builds, as distinct from `gotchas.md`, which records
surprises already worked around, and `complaints.md`, which holds friction between an agent and
the environment it works in. Each of these is either undecided or still costs time. All verified
by running them.

## The row is drawn from `ToolGroup`, not `ToolUse`

Which component draws a tool row depends on the transcript, and getting this wrong cost most of a
session. Probed by hooking all fourteen components and counting:

- **Collapsed**, `ToolGroup` draws one summary line and `ToolUse` never renders. Across 21 group
  renders it fired zero times.
- **Expanded** (ctrl+o, `--verbose`), each call draws as its own `ToolUse` row. `isExpanded` names
  exactly this, and is *"the one prop of the three a rewrite changes on the screen"* — a rewrite of
  `calls` is ignored, silently and without a word in the debug log.

So a props rewrite on `ToolUse` reaches the screen and one on `ToolGroup.calls` does not, and a
mod that hooks one of the two works in one view only.

`ToolResult` does render, but per tool rather than per row: every sighting was `AskUserQuestion`,
never a `code` call. Its doc — *"which the tool's own result renderer draws from `output`"* — means
a tool without a result renderer never gets the site, which is why the error could not be restyled
through it.

An errored call's text is drawn by the engine under the header in both views, from state no prop
reaches: `isErrored: false` does not suppress it, and `output` is absent on a failed call. A
successful call's result *is* in `output`, and can be withheld and redrawn.

## Content parts are drawn apart and read together

The row draws each part as its own block; a model receives their text concatenated, with `_meta`
invisible to it. A code part ran straight into a markdown part with nothing between them —
`function quote(va### What it does` — and nothing failed. Each tagged part is now announced by a
label part the row skips, which is the only signal that reaches both readers.

## The test kit cannot set a plugin's own options

`$.config.set` is refused under `claude plugin test`: *"no implementation for config.set:
nothing beneath the plugins answers config.set"*. `TestOptions` takes `plugins`, which loads
**inline** plugins beside the one under test, and nothing that reaches the folder plugin's
`options`. So a `userConfig` field cannot be exercised from a test, which is why `showCode` is a
tool argument and not plugin config.

## A hooks module imports only its own files and `claude-code`

Verbatim: *"a hooks module imports its own files by relative path and "claude-code", nothing
else"*. No bare specifier resolves, so no parser, no library. Vendoring a bundle and importing
it by relative path is the only route, and it cuts against keeping the plugin small enough that
`claude plugin validate` prints the whole of what it may do.

## A render-tree assertion passes for the wrong reason unless it reads props

A helper that collects `Text` children cannot see a `Code` or `Markdown`, which are leaves. A
guard asserting a row was "left to the engine" passed with the gate deleted, because the extra
blocks were invisible to it. Assert on the elements' props, and prove the guard bites by
breaking the gate on purpose.

## Walking a render tree recurses forever on a leaf

`children` is absent on a leaf, and a walker that recurses into it hangs — `claude plugin test`
ran for two minutes with no output and had to be killed. Guard the undefined case; the engine
placeholder and every leaf element hit it.

## The description names one of the three capability modules, and it is the wrong one

Audited over a 114-call session (*JS SDK bannedAt validation error*, 2026-09-19): **92 calls used
`sh`, none used `virtual:state`, and three used `virtual:sandbox` — all in the first three
minutes.** To patch a minified bundle the session built a twenty-line Node script as a JavaScript
string inside its module and shipped it to disk through a heredoc, hand-escaping its backticks
through `String.raw` and string concatenation. Five calls wrote host files that way, nineteen more
read them through `cat`, `sed -n` and `grep -n`. It then reported that codemode should grow a
capability for reaching the host disk. All of it is `state.writeFile`, `state.readFile`,
`state.replaceInFile` and `state.searchFiles`.

`describe.ts` names `virtual:sandbox` three times and `virtual:state` never. It puts the in-memory
filesystem's five signatures in the one code block a reader will skim, and makes the worked example
`import { readdir } from "virtual:sandbox"`. Two paragraphs later it recommends `replaceInFile` and
`replaceInFiles` without naming the module they come from, so a reader shown only `virtual:sandbox`
files those under the in-memory filesystem too.

Discovery itself works: the session read `/node_modules` first as instructed, and its first call
listed all three modules. The description steers past what discovery found. Name all three, with
one line each saying which disk it touches.

## Truncation keeps the head, and a crashed process puts its error at the tail

`budget = { maxChars: 24_000 }` in `content.ts` clips from the front only. Two calls in that
session lost 59,165 and 65,708 characters of a minified bundle, and with them the exception Node
had printed after it. Three further calls — `head -c 1200`, then `grep -v | tail -c 1500`, then
`awk 'length($0) < 400'` — recovered the one line that mattered: *"TypeError: Cannot read
properties of undefined (reading 'LineFeed')"*. Roughly 12,000 tokens of minified source reached
the model in place of the sentence it needed. Keep both ends around the marker.

## `sh` output is unbounded, so the filtering happens in the shell instead of the module

There is no cap and no `truncated` flag, so a call has to guess before it runs: `2>&1 | head -c
1200`, `| tail -25`, `awk 'length($0)<300'`. Blind cuts, and they cost round trips in both
directions —

    pnpm add -D … --silent > up.log 2>&1; echo add=$?   → add=1
    awk 'length($0)<300' up.log | tail -20              → ""
    pnpm add -D … 2>&1 | tail -20                       → ERR_PNPM_ADDING_TO_ROOT

Three calls to learn that `pnpm add` wanted `-w`, because the failure was redirected out of the
result to keep it small and then filtered away. `sh({ command, maxBytes })`, or
`{ stdout, stderr, exitCode, truncated }` with a cap, lets the module filter what it actually got.

## ANSI escapes pass through `sh`, and push the result out of a block scalar

Eleven of the 114 results carried raw escapes. `pnpm patch-commit`'s progress bar turned forty
`-` characters into roughly seven hundred, and the session's final verification — the payoff of
the whole task — arrived as:

    afterPatch: "null -> \e[1mnull\e[22m

      member -> \e[33mtrue\e[39m 2026-09-19T00:00:00.000Z gmem_x\n"

They are never information here, they roughly double the size, and they are what forces YAML out
of a `|` block and into the escaped double-quoted form. Strip them in `sh` by default, with
`stripAnsi: false` to keep them.

## A runtime throw reports its message and nothing else

`errorText` in `executor.ts` is `error instanceof Error ? error.message : String(error)`, so the
stack goes nowhere. A module that parsed three separate shell results answered `Error: Unexpected
end of JSON input` — not which of the three, not that it was `JSON.parse`, not that the shell had
exited 1 with its output on stderr. Whatever the module had already exported is lost with it.

Distinct from the load failures in `gotchas.md`, which never ran, and from the unreported writes
in `complaints.md`, which is about the host: this is a module that ran and threw. Carry the stack,
or at least the line, and return the exports computed before the throw.

## A regex search finds matches that the matching replace will not replace

`searchText` compiles its pattern multiline; `replaceInFile` and `replaceInFiles` do not. Verified
against the same four-line file:

    searchText    { query: "^TODO", options: { regex: true } }    → 2 matches, lines 2 and 3
    replaceInFile { search: "^TODO", options: { regex: true } }   → 0 replacements

So a pattern developed with `searchText` — which is how anyone would develop one — silently
replaces nothing, and the call reports success rather than a mismatch.

The replacement string is the worse half. It is inserted literally, so a capture group is never
substituted:

    replaceInFile { search: "TODO: (.+)", replacement: "[$1]", options: { regex: true } }
    → { replaced: 2, content: "# notes\n[$1]\n[$1]\ndone\n" }

Two lines overwritten, the captured text gone, and `replaced: 2` returned as though it had worked.
`\1` and `$&` behave the same way. This is the one failure in the set that destroys data rather
than spending time.

Both are `@cloudflare/shell`'s implementations, served unchanged, and the declarations say nothing
about either. Until the two sides agree, the declarations should at least say which flags each
compiles and that the replacement is literal.

## Undone

- **A non-function default export could be the answer rather than an error.** It costs a round
  trip, and in the audited session that round trip was the one that would have read all three
  `index.d.ts` files — on the retry the agent fetched only `virtual:codemode`'s, and so never
  learned the host filesystem existed. Treating `export default <value>` as the value would
  remove the trap; the cost is losing a check on a module that meant to export a function.
- **The row's collapsed and expanded views are covered unevenly.** The `ToolUse` hook has tests
  for every kind it draws; the `ToolGroup` hook, which puts summaries under the collapsed line,
  has none. It was written after the render sites were understood and never got the same pass.
- **`virtual:content` and `virtual:arguments` publish no declarations.** The bootstrap tells a
  reader to look in `/node_modules`, and those two are not there. So the signatures get guessed:
  a session passed a `Uint8Array` to `image()`, got *"bytes is not iterable"*, and spent two
  calls learning it wanted base64. See the roadmap.
- **`Image` is drawn at a fixed 60×20 cells.** A guess, not a measurement, and a picture has no
  say in it. Nothing has drawn one yet outside a test.
- **The compression test is a smoke test, not a regression test.** Breaking the fix on purpose,
  under gzip and brotli, did not fail it — local http does not reproduce what a live host did.
