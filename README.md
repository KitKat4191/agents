# agents

Tooling that gives a coding agent a smaller, sharper surface to work through.

## `packages/codemode`

A single `code` tool. The agent writes an ES module instead of making a tool call per
step; it runs in a sandboxed V8 isolate with no network and no process, reaching the host
only through what it imports: `state` for the host filesystem, `codemode` for a shell. A
third module, `sandbox`, is a filesystem of its own — scratch space the host never sees,
and where every module's declarations are filed under `/node_modules` for the agent to
read on demand.

Two front ends over that one sandbox:

- **`plugin/`** — a Claude Code mod. Its hooks register the tool and serve it from a
  daemon, and the sandbox reaches nothing of its own: every read, write and command is a
  call on `$`, which the engine, another plugin's hooks and an administrator's policy can
  see, rewrite or refuse. Six calls are the whole of it — `fs.read`, `fs.write`, `fs.list`,
  `fs.exists`, `fs.stat`, `process.run` — and `claude plugin validate` prints them.
- **`src/main.ts`** — the original MCP server, where those capabilities reach the disk in
  its own process. Still registered, until the mod has earned the place.

```sh
pnpm install && pnpm run build && pnpm run test
```

`pnpm run test` runs the Node tests beside `src/` and then the plugin's own, through
`claude plugin test`.

Built on Cloudflare's [`@cloudflare/codemode`](https://www.npmjs.com/package/@cloudflare/codemode),
running inside a local [`workerd`](https://github.com/cloudflare/workerd) isolate driven
by Miniflare, and [`@cloudflare/shell`](https://www.npmjs.com/package/@cloudflare/shell),
whose `state.*` stdlib runs on the host over an adapter for real disk. No Cloudflare
account, no network, entirely local.

## Docs

| | |
| --- | --- |
| [architecture.md](docs/architecture.md) | How one call travels, and what is ours versus Cloudflare's |
| [decisions.md](docs/decisions.md) | Why this shape, and every option tried and rejected |
| [gotchas.md](docs/gotchas.md) | Hard-won facts, each verified by running it |
| [setup.md](docs/setup.md) | Host wiring that lives outside this repo, and the single point of failure |
| [roadmap.md](docs/roadmap.md) | What is next, with the work sized |

**Start with [setup.md](docs/setup.md)** if you are picking this up cold: most of
what makes it work is Claude Code configuration, not code in this repo.
