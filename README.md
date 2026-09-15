# agents

Tooling that gives a coding agent a smaller, sharper surface to work through.

## `packages/codemode`

An MCP server exposing a single `code` tool. The agent writes JavaScript instead
of making a tool call per step; the code runs in a sandboxed V8 isolate with no
filesystem, no network and no process, reaching the host only through one audited
surface: `state.*` for the filesystem, `codemode.sh` for everything else.

```sh
pnpm install && pnpm run build && pnpm run test
```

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
