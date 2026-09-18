# Issues

Open problems and friction, as distinct from `gotchas.md`, which records surprises already
worked around. Each of these is either undecided or still costs time. All verified by running
them.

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

## `planEdits` plans every instruction against the file on disk

Two instructions touching one file overwrite each other: each is planned from the same starting
content, applied in order, so only the last survives. `applyEditPlan` still reports
`totalChanged` counting both, and lists every file as `changed: true`. Three of seven edits were
lost this way and the result looked like a success — a comment describing code that was never
written, and two tests still asserting a contract that had been replaced.

Use `replaceInFile` per edit and read its `replaced` count, or `applyEdits` with whole-file
content, which is transactional and cannot half-apply.

## Content parts are drawn apart and read together

The row draws each part as its own block; a model receives their text concatenated, with `_meta`
invisible to it. A code part ran straight into a markdown part with nothing between them —
`function quote(va### What it does` — and nothing failed. Each tagged part is now announced by a
label part the row skips, which is the only signal that reaches both readers.

## The sandbox runs JavaScript, and says so only by failing to parse

A type annotation in a `code` module is a syntax error: *"the code is not valid JavaScript:
Unexpected token (3:5)"*. Every capability ships `.d.ts` declarations and the tool describes its
argument as "an ES module", both of which read as TypeScript being welcome; the parser is acorn
with no TypeScript support. The error names the token, never the rule.

## A wrong assumption inside a module costs a whole round trip

A pattern anchored at the wrong indentation returned `[]` — not a hint that the indentation was
six spaces rather than four, just an empty answer. With a grep a bad pattern is one cheap retry;
here it is write, run, read, rewrite. Worth returning the measurements beside the answer (the
indent actually found, the count scanned) so an empty result explains itself.

## A tool-schema change needs a session restart, and fails soft until then

`showCode` was added to the schema and the running server kept serving the old one, so the value
arrived as the string `"true"` and the boolean gate refused it — the feature silently did
nothing. `codemode/encoding` behaved the same way: every result read as `text` until restart.
Neither failed loudly. When a change spans the server's schema, expect one restart before any
observation means anything.

## The test kit cannot set a plugin's own options

`$.config.set` is refused under `claude plugin test`: *"no implementation for config.set:
nothing beneath the plugins answers config.set"*. `TestOptions` takes `plugins`, which loads
**inline** plugins beside the one under test, and nothing that reaches the folder plugin's
`options`. So a `userConfig` field cannot be exercised from a test, which is why the `showCode`
opt-in is a tool argument and not plugin config.

## A hooks module imports only its own files and `claude-code`

Verbatim: *"a hooks module imports its own files by relative path and "claude-code", nothing
else"*. No bare specifier resolves, so no parser, no library. Vendoring a bundle and importing
it by relative path is the only route, and it cuts against keeping the plugin small enough that
`claude plugin validate` prints the whole of what it may do.

## `$.fs` writes are not readable the instant the call returns

A probe wrote its file and three checks in a row found nothing; the file was there later, with
the right content. The write was never refused. Absence immediately after a call is not
evidence — re-check before concluding anything about `$.fs`.

## A render-tree assertion passes for the wrong reason unless it reads props

A helper that collects `Text` children cannot see a `Code` or `Markdown`, which are leaves. A
guard asserting a row was "left to the engine" passed with the gate deleted, because the extra
blocks were invisible to it. Assert on the elements' props, and prove the guard bites by
breaking the gate on purpose.

## Walking a render tree recurses forever on a leaf

`children` is absent on a leaf, and a walker that recurses into it hangs — `claude plugin test`
ran for two minutes with no output and had to be killed. Guard the undefined case; the engine
placeholder and every leaf element hit it.

## Undone

- **The row's collapsed and expanded views are covered unevenly.** The `ToolUse` hook has tests
  for every kind it draws; the `ToolGroup` hook, which puts summaries under the collapsed line,
  has none. It was written after the render sites were understood and never got the same pass.
- **`virtual:content` and `virtual:arguments` publish no declarations.** The bootstrap tells a
  reader to look in `/node_modules`, and those two are not there. See the roadmap.
- **`Image` is drawn at a fixed 60×20 cells.** A guess, not a measurement, and a picture has no
  say in it. Nothing has drawn one yet outside a test.
- **The compression test is a smoke test, not a regression test.** Breaking the fix on purpose,
  under gzip and brotli, did not fail it — local http does not reproduce what a live host did.
