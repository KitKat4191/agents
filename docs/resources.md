# Resources

External work this project builds on, or should read before deriving its own. Each entry is
pinned to the version that runs or the commit that was read: defaults drift between versions, and
a remembered link is a guess.

## just-bash — the filesystem design, already built and hardened

`just-bash@3.4.2`, Apache-2.0, <https://github.com/vercel-labs/just-bash>, read at commit
`a25da1dace354bb8354764cf8eeab6a8140245fc` (2026-09-16). A bash interpreter and some 97 coreutils
written in TypeScript over a virtual filesystem, built for agents. `awk`, `sed`, `grep`, `jq`,
`sqlite3` and CPython-via-emscripten are all reimplementations, not bindings.

What makes it worth reading here is `packages/just-bash/src/fs/`, which is the design the
roadmap's filesystem entry was deriving, already built:

    mountable-fs/   a mount table over their `IFileSystem`   20 KB, 15 KB of security tests
    overlay-fs/     copy-on-write over a real directory      48 KB, 58 KB of security tests
    read-write-fs/  the real host filesystem                 59 KB, 51 KB of security tests
    traversal.ts    a branded `CanonicalPath<Policy>` — "proven to be inside a validation root"

The proportions are the finding. The roadmap sized a mount table at "roughly 120 lines"; upstream
it is 20 KB of implementation against 15 KB of tests that exist only to attack it, and the
real-filesystem driver is larger still. Whatever shape we pick, the security surface is most of
the work.

Their answer to the symlink question, verbatim from `src/fs/overlay-fs/overlay-fs.ts`:

> Symlinks are blocked by default (`allowSymlinks: false`). All real-FS access goes through
> `resolveRealPath_()` / `resolveRealPathParent_()` gates which detect symlink traversal via path
> comparison and return the canonical path for I/O (closing the TOCTOU gap). New methods must use
> these gates — never access the real FS directly.

Which is sharper than resolving and re-matching: they resolve *and refuse*, route every access
through one gate, and put "inside the root" in the type system rather than in a convention.

`THREAT_MODEL.md` at the repository root (401 lines) is worth reading whole before we bound
anything, and one of its trust assumptions is load-bearing for us:

> Node.js does not expose portable descriptor-relative filesystem APIs, so `ReadWriteFs` cannot
> make pathname validation, private-file metadata changes, and entry replacement atomic against an
> external host actor.

A bound enforced in JavaScript over `node:fs` is therefore not atomic against anything else
touching the tree. That is a limit of the approach, not of their implementation, and it applies
to ours identically.

**What it is not.** It cannot run a host process — no `pnpm test`, no `git`, no `node`. Its own
`bash`, `sh` and `timeout` are interpreters. So it is no replacement for `sh`; it replaces what
`sh` is *misused* for — `grep`, `sed`, `awk`, `head`, `jq` over files — which is most of what the
audited session in `issues.md` spent `sh` on.

**The shape worth considering**, unevaluated: a `Bash` whose `IFileSystem` is our capability
filesystem. The agent would get shell ergonomics over the same paths `readFile` sees, inside the
isolate, with no process spawn and no ANSI — and `sh` would shrink to its one irreducible job of
running things on the host. The cost is binding `IFileSystem` to `@cloudflare/shell`'s
`FileSystem`, and the two are not the same shape.

## Cloudflare's agents monorepo — where codemode and shell come from

`@cloudflare/codemode@0.5.2` and `@cloudflare/shell@0.4.3`, both from
<https://github.com/cloudflare/agents>. `STATE_TYPES`, `stateToolsFromBackend`, `resolveProvider`,
`gitToolsFromFs` and the ~46 `state.*` operations live here, which is why their semantics are
inherited rather than chosen: the regex disagreement between `searchText` and `replaceInFile` in
`issues.md` is upstream's, and so is its fix.

Also the home of the two Worker-only entry points the roadmap wants to report upstream,
`normalizeCode` and `stateToolsFromBackend`.

## workerd and miniflare — the isolate and the process around it

`miniflare@4.20260625.0` (<https://github.com/cloudflare/workers-sdk>, under
`packages/miniflare`), `workerd` `1.20260625.1` and `@cloudflare/workers-types@5.20260919.1`
(both <https://github.com/cloudflare/workerd>), the last of which now types `src/gateway/`.

The Worker Loader API, compatibility-date behaviour and the Images binding's silent limits are
all theirs. `gotchas.md` records what was measured against these exact versions, which is the
reason to pin them here rather than read whatever the current docs say.

## acorn — the module parser

`acorn@8.18.0`, <https://github.com/acornjs/acorn>. `module.ts` parses every submitted module
with it, which is what lets a fault be named before workerd reports it as `Failed to start
Worker:`. It has no TypeScript support, and that is the whole of "the sandbox runs JavaScript,
and says so only by failing to parse" in `complaints.md`.
