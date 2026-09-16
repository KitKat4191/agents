# Roadmap

## Next: `git.*` without a shell

`@cloudflare/shell` ships `gitToolsFromFs(filesystem, options)` — a ToolProvider
over isomorphic-git covering `init`, `clone`, `status`, `add`, `rm`, `commit`,
`log`, `branch`, `checkout`, `fetch`, `pull`, `push`, `diff` and `remote`. It
takes the same `FileSystem` `state.*` already runs on, so `NodeFileSystem` is the
only argument it needs, and its entry point imports no `cloudflare:workers` — none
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
  module and one per capability, every call. Whether that costs anything measurable
  is unknown — see the latency note in `architecture.md`. If it does, the capability
  modules are byte identical between calls and `WorkerLoader.get(id, callback)`
  caches by id where `load()` does not.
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
