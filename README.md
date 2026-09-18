# agents

Tooling that gives a coding agent a smaller, sharper surface to work through.

## The packages

A single `code` tool. The agent writes an ES module instead of making a tool call per step; it
runs in a sandboxed V8 isolate with no network and no process, reaching the host only through what
it imports: `state` for the host filesystem, `codemode` for a shell. A third module, `sandbox`, is
a filesystem of its own — scratch space the host never sees, and where every module's declarations
are filed under `/node_modules` for the agent to read on demand.

| | |
| --- | --- |
| [`codemode-sandbox`](packages/codemode-sandbox) | The isolate and its capabilities: workerd through Miniflare, the providers, the declarations, the module parser |
| [`codemode-mcp`](packages/codemode-mcp) | The MCP server that runs the code and serves the `code` tool |
| [`codemode-claude-plugin`](packages/codemode-claude-plugin) | The Claude Code plugin: its manifest registers the MCP server, its hooks module draws the tool's row |

```sh
pnpm install && pnpm -r build && pnpm -r test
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
