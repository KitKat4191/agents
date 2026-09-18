# Roadmap

## Next: retire the MCP path

Both front ends register `mcp__codemode__code`, so only one can answer in a session and
the MCP server has to be run with `--strict-mcp-config` off to the side while the mod is
on trial. What ends the trial is a week of real use; what it costs to end it is small:
remove the server from `~/.claude.json`, delete `src/main.ts`, `src/server.ts` and
`src/capabilities.ts`, and with them `@modelcontextprotocol/sdk`, `zod` and
`@cfworker/json-schema` — and the `codeMcpServer` workaround in `docs/gotchas.md` goes
with them, since nothing else reaches its generated declarations.

Two things to settle before the server goes, because it is the fallback until then:

- **A session without the flag has no tool.** Hooks modules load only under
  `CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1`, and with the built-in tools denied there is
  nothing else to act with. Either the flag goes in the environment for good (in
  `~/.config/lnk`, so it is not one machine's), or the server stays registered.
- **Distribution.** The plugin is `packages/codemode/plugin` and its daemon is
  `../src/daemon-main.ts`, so installing the plugin alone would install something that
  cannot start. Either the daemon is bundled into the plugin folder at build time, or the
  marketplace entry ships the whole package.

## Then: the brokered path, cheaper

Measured, `searchFiles` over 14 files: 26 ms in-process, 250 ms through the mod, 73
capability calls in 74 steps. One call per step, because the stdlib awaits each in turn —
so the batching the protocol already supports never engages, and the cost is a round trip
(~2 ms) plus a call on `$` (~1 ms) per file touched.

Three ways at it, in the order they are worth trying. A **read-through cache** in the
daemon keyed by path and mtime, which turns the second pass over a tree into nothing;
`searchFiles` reads each file once, so this helps the workflow, not the call. **Coarser
crossings** for the operations that are read-only and bounded — a `grep` through one
`process.run` the way `glob` already uses `find` — which trades exactness for one round
trip and should be measured before it is believed. And **the stdlib reading concurrently**,
which is upstream's to change, not ours.

None of this is urgent: a call that touches one file or runs one command is no slower than
it was, and that is most calls.

## After that: one filesystem, mounted

Two `FileSystem` drivers behind two modules is the wrong seam. `state` and `sandbox`
differ only in which disk they reach, yet each is a separate import carrying its own
11.5 KB of declarations — and because `@cloudflare/shell` generates both from one
hard-coded `STATE_TYPES`, the sandbox's copy declared the wrong module until
`declaredAs` rewrote it. One driver removes that defect instead of correcting it.

The shape: a `MountedFileSystem implements FileSystem` holding a table — `/host` to
`NodeFileSystem`, `/workspace` to `InMemoryFs`, `/node_modules` to the declarations,
read-only — routing each call by longest-prefix match and translating paths on the way
back. `filesystems.ts` collapses to one `stateToolsFromBackend`, one provider, one set
of declarations. Which disk a call reaches stops being a property of the import and
becomes a property of the path, the way every other filesystem works. Staging a file is
then `cp` across mounts, and `/host` is the live view that `./virtual` only snapshots.

Capabilities import under their own specifiers after that, starting with
`virtual:fs/promises` — an API the model already knows, in place of generated `state.*`
declarations. Verified by running it: `gateway.js` keys the module map by provider name
and workerd's loader takes the key literally, so `virtual:fs/promises`, `virtual:fs` and
even `node:fs/promises` all resolve and import cleanly. Take the `virtual:` prefix and
not that last one: an agent importing `node:fs/promises` and getting a subset will read
every missing member as a Node bug.

`/node_modules` mounts at the root, never under `/workspace`. Declarations sitting in
the agent's own writable scratch are declarations it can corrupt or delete.

**What to settle first, because neither is a detail:**

- **Isolation moves from construction to code.** Today the sandbox cannot reach the host
  disk because `InMemoryFs` has no way to. Afterwards it cannot because prefix matching
  is correct — and `symlink` and `realpath` are both on the `FileSystem` interface, so a
  link under `/host` is a way out of the tree. Mount `/host` read-only by default, or
  root it at the project, and leave the mount table as the only place that decides.
- **`fs/promises` is poorer than the stdlib it replaces.** `searchFiles`,
  `replaceInFiles`, `walkTree`, `planEdits`/`applyEditPlan` with rollback and the archive
  operations have no equivalent in it, and those are the ones that save round trips.
  Either keep them under a second specifier or accept losing them. A shim also cannot
  offer `open()`/`FileHandle`, streams, `watch` or anything fd- or offset-based, because
  the backend is whole-file only — declare the subset tightly and make the absent members
  throw with a pointer to the replacement.

Sizing: roughly 120 lines for the mount table and 120 for the shim and its declarations,
against the deletion of `sandboxProvider`, `declaredAs` and one of the two declaration
files. The bootstrap the agent reads before it can do anything drops from 23 KB to an
estimated 2 KB.

## Dependencies the agent can import

`module.ts` already parses the entry with acorn and enumerates its imports, and
`importFault` rejects every specifier that is not a capability. Auto-resolution is that
same branch doing something else — resolving and bundling rather than refusing. The
plumbing is in place; what is missing is a resolver behind it.

**Verified by running it against the loader:**

- Relative imports between injected modules resolve, nested directories included.
- A module may be `js`, `cjs`, `text`, `data`, `json`, `py` or `wasm`. CJS works, which is
  what makes the npm ecosystem reachable at all.
- esbuild-bundled `yaml` (204 KB) and `zod` (760 KB) both load and run.
- `node:*` built-ins need `compatibilityFlags: ["nodejs_compat"]` on the `load()` call in
  `gateway.js`, and work with it. Without it, `No such module "node:buffer"`.
- `import()` of an injected module works, but every module still has to be in the map
  before the worker starts.
- json modules load, though the default export was not the shape expected — probably an
  import attribute. `text` behaves.

**Bundle; never serve a package tree.** A dependency bundled with no externals cannot
import a capability — esbuild fails to resolve `codemode` at build time, so `sh` and the
filesystem stay out of third-party reach. Injecting a package's real files would give that
up, because the module map is flat and anything in it can import by name. That property is
the reason to bundle, not the convenience.

**The fork is who chooses a dependency, and whether anything new runs on the host.**
Resolving from the project's own `node_modules` costs nothing new: the set is one a human
already approved in a `package.json`, esbuild bundles on demand, and a cache keyed by
resolved path and mtime keeps it cheap. A small vendored set, bundled at build time, is
the floor for working outside a project. Neither reaches the network.

Installing from npm on demand does reach it — `pnpm add` on a name derived from
agent-written text, where a typo is a supply-chain event and `--ignore-scripts` only
blunts it. Fetching pre-built ESM from a CDN is the same reach without host execution,
since that code only ever runs in the isolate, and is the better of the two if either is
wanted. Both belong behind a flag that is off. When a package is missing, name the fix
instead — `pnpm add zod` in the project — which puts a person at the point where
supply-chain decisions belong.

Separately, and nearly free: let the agent import a module it wrote to `/workspace`.
Relative specifiers already resolve, so this needs only `prepare` reading the file in.

**What to settle first:**

- **Per-call compile cost, now measured.** A bundled `zod` is 760 KB injected and compiled
  on every call, which costs 17 ms — worth caching, but not a prerequisite. See the
  caching item below for why the id is the hard part.
- **What `nodejs_compat` exposes.** It is the difference between most packages working and
  most not, but this sandbox is worth something because its surface is small, and what the
  flag adds under `globalOutbound: null` has not been audited.

## `git.*` without a shell

`@cloudflare/shell` ships `gitToolsFromFs(filesystem, options)` — a ToolProvider
over isomorphic-git covering `init`, `clone`, `status`, `add`, `rm`, `commit`,
`log`, `branch`, `checkout`, `fetch`, `pull`, `push`, `diff` and `remote`. It
takes the same `FileSystem` `state.*` already runs on, so `NodeFileSystem` is the
only argument it needs — or the mount table, once there is one, with repositories
reached under `/host` — and its entry point imports no `cloudflare:workers`, so none
of the workaround in `src/filesystems.ts` applies.

**What to settle first, because neither is a detail:**

- **Commits would be unsigned.** Their `commit` passes `fs`, `dir`, `message` and
  `author` to isomorphic-git and nothing else — there is no signing callback to
  hand the 1Password SSH agent. Every commit made this way bypasses signing.
- **It is a new outbound channel.** `clone`, `fetch`, `pull` and `push` make HTTP
  requests from the Node host, which nothing in the isolate boundary constrains.
  The auth token would live in host code, never in the sandbox — that part is
  Cloudflare's design and it holds — but the network reach is real and new.

Read-only `status`, `log` and `diff` carry neither problem and are worth having on
their own.

## Smaller open items

- **Five modules compile per call.** The loader compiles the entry, the agent's
  module and one per capability, every call. Measured over 15 runs: 3 ms median for
  the current set, 20 ms once a 760 KB bundled `zod` joins it — real, but small
  beside a tool call's round trip. `WorkerLoader.get(id, callback)` drops a repeat
  to 0 ms where `load()` does not, and a fresh id each call stays at 18 ms, so it is
  the id that caches. Two consequences before reaching for it: the callback runs
  only on a miss, so the id has to be derived from the module map or a stale worker
  serves the previous call's code; and a worker kept alive keeps its module state
  alive with it, which per-call disposal currently rules out.
- **Commit signing.** This repo is unsigned (`git log` shows `N`). The dotfiles
  repo signs via a 1Password SSH agent. Decide whether to enable it here.
- **A runaway still wedges the runtime.** `cpuMs` does nothing locally. The
  timeout disposes and recreates, but a tight loop starves concurrent calls
  until it fires.
- **Defence in depth.** bubblewrap or Landlock around the workerd process would
  close the gap workerd's README names. Additive; no executor change. Verified
  present on this machine: unprivileged user namespaces, Landlock ABI 7,
  seccomp. Absent: `bwrap`, `nsjail`, `firejail`, `podman`; `docker` is a broken
  Windows shim.
- **Upstream report.** Two entry points are reachable only from inside a Worker
  although nothing in them needs one: `normalizeCode` from `@cloudflare/codemode`,
  and `stateToolsFromBackend` from `@cloudflare/shell/workers`. One issue covers
  both. Worth filing.
