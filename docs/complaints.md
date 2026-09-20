# Complaints

Friction between an agent and this environment: the sandbox a `code` call runs in, the
capabilities it edits through, and what the harness lets it see afterwards. Distinct from
`issues.md`, which holds the open problems of the thing being built, and from `gotchas.md`, which
records surprises already worked around. Every entry was verified by running it.

Four of them — `planEdits`, the `replaceInFile` echo, `searchFiles`, `readFile` — are
@cloudflare/shell's API rather than this repo's. They arrive through `stateToolsFromBackend`
and are spread into the provider in `filesystems.ts` as `{ ...host, name: "fs" }`, which is the
one seam where they could be overridden here, at the cost of declarations that no longer come
from upstream's own.

## A failed call keeps the writes it already made, and reports none of them

A module had rewritten nine files through `replaceInFile` when it hit a bad export. The call came
back as `Error: __agent is not a function` and nothing else.

An error naming only the last statement reads as *nothing happened*, so the obvious next move —
fix the export, run it again — re-applies every edit that was not idempotent. One was not: a test
argument went `true` → `false` on the first pass and the batch was re-run on top of it. It took a
grep to find and a call to revert.

A call that mutated the host should say what it mutated even when it fails. At the point of the
throw the paths are known; a failure that lists them turns a silent double-apply into a decision.

Half settled. The error path returned the error text and nothing else, dropping `outcome.logs`
it already held — so a module that had said what it touched with `console.log` was silenced at
exactly the moment that decides whether running it again is safe. It now answers with
the error text and `outcome.logs` together, so a failing call can account for itself. What it
did not print, still nothing lists for it.

## The sandbox runs JavaScript, and says so only by failing to parse

A type annotation in a `code` module is a syntax error: *"the code is not valid JavaScript:
Unexpected token (3:5)"*. Every capability ships `.d.ts` declarations and the tool describes its
argument as "an ES module", both of which read as TypeScript being welcome; the parser is acorn
with no TypeScript support. The error names the token, never the rule.

Now that those declarations are real `declare module` blocks a compiler resolves, the wrong signal
is stronger, not weaker: the types are genuinely checkable, and the code they describe still may
not carry one.

The position it gives is into a file nobody has. `export { total: source.length }` — plausible
enough to type, invalid JavaScript — came back as `Unexpected token (27:14)`, and the module it
names exists only inside the call that sent it. Counting to line 27 of one's own paste is the only
way to use that.

Settled: the message carries the line it stopped on, under the position that names it.

```
the code is not valid JavaScript: Unexpected token (2:7)
2 | 	const = 1;
```

The declarations were not quite what the entry above credits them with, either.
`virtual-codemode.d.ts` wrote `declare const codemode` inside its own `declare module`, which is
TS1038: a compiler resolves the block and then refuses it. Nothing had ever pointed a compiler
at them, so it never surfaced. All four now pass `tsc --noEmit --strict`.

## A wrong assumption inside a module costs a whole round trip

A pattern anchored at the wrong indentation returned `[]` — not a hint that the indentation was
six spaces rather than four, just an empty answer. With a grep a bad pattern is one cheap retry;
here it is write, run, read, rewrite. Worth returning the measurements beside the answer (the
indent actually found, the count scanned) so an empty result explains itself.

## `planEdits` plans every instruction against the file on disk

Two instructions touching one file overwrite each other: each is planned from the same starting
content, applied in order, so only the last survives. `applyEditPlan` still reports
`totalChanged` counting both, and lists every file as `changed: true`. Three of seven edits were
lost this way and the result looked like a success — a comment describing code that was never
written, and two tests still asserting a contract that had been replaced.

Use `replaceInFile` per edit and read its `replaced` count, or `applyEdits` with whole-file
content, which is transactional and cannot half-apply.

## Every `replaceInFile` echoes the whole file back

`StateReplaceResult` is `{ replaced, content }`, and `content` is the entire post-edit file. A
one-word fix to a 200-line test returned all 200 lines. `replaceInFiles` is better designed — it
answers with a `diff` per file — and the single-file call should answer the same way, or take the
same `dryRun` and let the caller ask.

In a loop this compounds: nine edits meant nine whole files, which is why the edit batches here
destructure `{ replaced }` and throw `content` away. That is a workaround for a default that
should not need one.

## Structured results are YAML-folded, so multi-line strings arrive reflowed

`textPart` calls `YAML.stringify(shrunk)` with no options
(`packages/codemode-mcp/src/content.ts:131`). The `yaml` package defaults to a *folded* block
scalar (`>`) past its line width, which rewraps the string and inserts a blank line between every
source line. So a numbered slice of a file, returned as one field of an object, comes back
double-spaced with its indentation mangled and its line breaks moved — unreadable exactly where
reading matters, and roughly twice the tokens.

A returned string alone escapes this (it leaves as `encoding: "text"`), which is why reading a
file whole was cheaper than reading the twenty lines wanted. That is backwards.

```js
YAML.stringify(shrunk, { lineWidth: 0, blockQuote: "literal" })
```

`lineWidth: 0` stops the folding, `blockQuote: "literal"` writes `|` instead of `>`. Both are
inside this repo.

Mostly settled since, from the other end: a string export is no longer put through YAML at all, so
it arrives as the module wrote it. What still folds is a value that is genuinely structured, where
YAML is the right encoding and its line width is the wrong default. See `decisions.md`.

Confirmed from outside: of 114 results in an audited session, 31 came back folded and 19 more in
the escaped double-quoted form, which is worse — YAML wraps a long token mid-token with a `\`
continuation, so a scratchpad path the agent had to copy into its next call arrived split across
two lines as `…d48\` / `-1936978b9f31/…`. `lineWidth: 0` settles both forms.

Settled: both options are passed now. A structured result's multi-line string arrives as a `|`
literal block, line for line, where it used to arrive as a `>` folded one with a blank line
inserted between every source line and anything past eighty columns rewrapped.

## `searchFiles` cannot exclude, and its context options are all-or-nothing

Every glob broad enough to find the source is also broad enough to find `node_modules`, so each
search is followed by `.filter((hit) => !hit.path.includes("node_modules"))` in the caller. An
`exclude` option would remove that from every call site.

The context options are a sharper edge: `contextBefore`/`contextAfter` apply to every match across
every file, and combined with the folding above, one search for `showCode` returned six matches
wrapped in three lines of context each and cost more than reading both files whole. There is no
way to ask for *just the paths and line numbers*, which is what a first search always wants.

## Reading part of a file means reading all of it

`readFile` takes a path and nothing else. Every look at twenty lines is a whole file over the wire
plus `.split("\n").slice()` in the caller — written out four separate times in one session. An
`offset`/`limit` pair, or a `readLines`, would end it.

## Nothing compares the tree to git

`diff` compares two files and `diffContent` a file against a string, but neither answers *what have
I changed*. Reviewing an edit meant shelling out to `git diff`. For a capability set otherwise
built around editing a working tree, the one question every edit ends on is the one it cannot
answer.

## Running anything is `sh` or nothing

The tests, the typecheck, the linter and the plugin validator all need `codemode.sh`. That is fine
as a boundary — but it means a session constrained to *no shell* can only ever hold for the reading
and editing half of a task, never for the half that proves the edit works.

## A tool-schema change needs a session restart, and fails soft until then

`showCode` was added to the schema and the running server kept serving the old one, so the value
arrived as the string `"true"` and the boolean gate refused it — the feature silently did
nothing. `codemode/encoding` behaved the same way: every result read as `text` until restart.
Neither failed loudly. When a change spans the server's schema, expect one restart before any
observation means anything.

It cuts the other way too. A server keeps serving whatever it loaded at startup, so a capability
removed from the tree — `git reset` over the commit that added it — stays live until something
restarts it, and the declarations list a module whose source is nowhere on disk.

The corollary is that a change to the tool cannot be watched working in the session that makes it.
Flipping `showCode` to draw by default is verified by sixteen unit tests and by nothing that
actually drew a row; every call in that session still drew its module because it passed
`showCode: true` explicitly. Correct, and unsatisfying.

## Half the virtual modules have no declaration, and the globals have none at all

The tool's description says every importable module has a declaration file in the declarations
directory. The directory holds two: `virtual-fs.d.ts` and `virtual-codemode.d.ts`.
`virtual:content` and `virtual:arguments` import cleanly and are written down nowhere — both are
generated per call by `contentExports()` and `argumentsModule()` in
`packages/codemode-sandbox/src/gateway/generate.js`, and nothing emits a `.d.ts` beside them.

So tagging a result means guessing at a signature. That `image` takes `(value, options)` is one
line of `generate.js`; what `options` accepts — `mimeType`, `alt`, `language` — appears only as
the fields of `Envelope` in `packages/codemode-mcp/src/content.ts`. Both were readable because the
session happened to be standing in this repo. Anywhere else the first tagged image is a guess.

The globals are the larger half. The isolate is workerd, so `CompressionStream`,
`DecompressionStream`, `Blob`, `Response`, `btoa` and `DataView` are all there — a PNG encoder
built on them worked on the first run, and nothing had said they would. The declarations describe
what a module imports and are silent on what it can reach without importing, which is the half
that differs most from wherever the agent learned to write JavaScript.

Half settled. Both modules are declared now, each registered where the thing it describes is
decided: `virtual:content` in `executor.ts`, beside the tag list it exports, and
`virtual:arguments` in `server.ts`, beside the four every call is given. The directory holds
four files and the tool's description is true of all of them. The globals are still undeclared,
and a call's own `arguments` still cannot be — they are not known until the call is made.

## A module cannot import anything, including what it just wrote

Each call is a fresh isolate. A value hung on `globalThis` in one call is absent from the next,
id and all. The only specifiers that resolve are `virtual:*`; a path is looked up in the module
graph and misses, so importing a file out of `scratch` answers `Error: No such module
"tmp/…/helper.js"`, leading slash eaten on the way.

Nothing built inside a call survives it. Drawing three pictures of this repo meant pasting the
same eighty-line PNG encoder and 5×7 bitmap font verbatim into three consecutive calls — `scratch`
held the pictures and could not hold the code that made them. The filesystem a module edits is not
the module graph it runs in.

On the sandbox's own terms the fix is small: it already writes the isolate's modules out as files
and serves them under `virtual:`. A scratch module registered the same way needs no new concept,
and makes a session's third call one that can use what the first two built.

## What one boolean cost

Flipping that default is nine lines across `register.tsx`, `server.ts` and three docs. The session
that produced it was not nine lines long, and not all of the difference was the tools.

- Searching with three lines of context on both sides before knowing what to look for. Paths and
  line numbers first, context once the file is chosen.
- Reading all three capability declarations, `virtual:images` included, which that task never
  touched.
- Re-running the failed batch instead of first asking what had landed. One check would have cost
  less than the revert did, and the writes were already known not to be transactional.
- Splitting a test in two, tripping the `max-statements` lint, and folding it back — a round trip
  avoided by counting first.

Three test runs — fail, pass, and a deliberate break to prove the guard bites — were not waste.
That is what the method costs, and it caught the lint regression.

## The shape of it

The tool is pleasant when a call is a question with a small answer. It is expensive when a call is
an *edit*, because three of its defaults — whole-file echoes, folded YAML, no partial reads — each
multiply the size of an answer nobody asked for, and because a failed call can leave the tree
changed while reporting nothing.

The folding is settled, and a failed call now says what it printed on the way. The other two are
upstream's, and both are a default rather than a missing feature: `replaceInFiles` already answers
with a diff per file where the single-file call answers with the file, and `readFile` is the only
reader in the set that takes no range. Overriding either is a few lines at the seam named at the
top; what it costs is a declaration that no longer comes from upstream's own.
