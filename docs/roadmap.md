# Roadmap

## Next: `@cloudflare/shell`

The biggest open win. It is the filesystem half to codemode's execution half —
their words: *"`@cloudflare/codemode`: executes sandboxed JavaScript that
orchestrates tools. `@cloudflare/shell`: provides filesystem backends and
`stateTools()` ToolProvider for codemode."*

`stateTools(fs)` is a ready-made ToolProvider exposing ~30 operations as
`state.*`, with type declarations generated for the prompt. Their own
translation table maps them onto the tools that were denied:

| Denied tool | `state` equivalent |
| --- | --- |
| Read | `readFile`, `readJson` |
| Write | `writeFile`, `writeJson` |
| Edit | `replaceInFile`, `replaceInFiles`, `updateJson` |
| Grep | `searchText`, `searchFiles` |
| Glob | `glob`, `find`, `walkTree` |

Plus `diff`, `hashFile`, archives, and `git.*` through isomorphic-git — git with
no shell at all.

**The work:** their two `FileSystem` implementations are virtual (in-memory, or
SQLite+R2 `Workspace`). Neither touches real disk. The interface is documented
as runtime-neutral and is **19 methods**, all thin wrappers over `node:fs` and
`fs.glob`: `readFile`, `readFileBytes`, `writeFile`, `writeFileBytes`,
`appendFile`, `exists`, `stat`, `lstat`, `mkdir`, `readdir`,
`readdirWithFileTypes`, `rm`, `cp`, `mv`, `symlink`, `readlink`, `realpath`,
`resolvePath`, `glob`. Write a `NodeFileSystem`, wrap it in
`FileSystemStateBackend`, pass `stateTools()` as a second provider.

Their design goals already state *"coarse host-side operations like `glob()` and
`diff()` to avoid chatty RPC"* — the same concern, solved at the right layer.

Payoff: four hand-written capabilities become ~30 of theirs, and `sh` shrinks
from load-bearing to a fallback.

Caveats: experimental at 0.4.3, and it is explicitly *"not a bash interpreter"*.

## Smaller open items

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
- **Upstream report.** `normalizeCode` is documented as a standalone import but
  is trapped behind a Worker-only entry. Worth filing.
