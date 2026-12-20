# agents

Tooling that gives a coding agent a smaller, sharper surface to work through.

## The packages

A single `code` tool. The agent writes an ES module instead of making a tool call per step; it
runs in a V8 isolate with no process and no filesystem of its own, reaching the machine only
through what it imports: `virtual:fs` for the filesystem — the real one, the files a shell sees at
the same paths — and `virtual:codemode` for a shell to run on it. Each module's declarations are a
real file the agent reads on demand, beside a scratch directory of its own.

| | |
| --- | --- |
| [`codemode-sandbox`](packages/codemode-sandbox) | The isolate and its capabilities: workerd through Miniflare, the providers, the declarations, the module parser |
| [`codemode-mcp`](packages/codemode-mcp) | The MCP server that runs the code and serves the `code` tool |
| [`codemode-claude-plugin`](packages/codemode-claude-plugin) | The Claude Code plugin: its manifest registers the MCP server, its hooks module draws the tool's row |

A prompt rewriter. Each prompt you type is put into its domain's precise terms before it reaches the
model: a fork of the session names what its words point to, a fresh completion rewrites it from that
alone, and a phrase with two readings that lead to different work is asked about first. Each rewrite
is logged with a Good/Bad row above the prompt, so live use becomes the test set.

| | |
| --- | --- |
| [`prompt-rewriter-claude-plugin`](packages/prompt-rewriter-claude-plugin) | The Claude Code plugin: `/rewriter` sets the mode (`context`, `replace`, `off`, and the experimental review flows `fill`, `paint`, `band`, `ask` and `key`), `/rewriter annotate` shows each rewrite under your message, and `/rewriter debug` shows stage 1's JSON in the transcript; rewrites are logged under the plugin's data folder |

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
| [resources.md](docs/resources.md) | Prior art and upstream, pinned to what runs |

**Start with [setup.md](docs/setup.md)** if you are picking this up cold: most of
what makes it work is Claude Code configuration, not code in this repo.
