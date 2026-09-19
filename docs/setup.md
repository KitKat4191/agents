# Setup and host wiring

Most of what makes this work lives **outside this repo**, in the user's Claude
Code configuration. A successor needs to know it exists.

## Build before running

`dist/gateway.js` is gitignored but required at runtime.

```sh
pnpm install
pnpm -r build       # esbuild bundles src/gateway/ for the workerd target
pnpm -r test        # sandbox and MCP under node --test, the plugin under claude plugin test
pnpm -r typecheck
pnpm exec oxlint --format default packages
```

Requires Node 24 or later; the source is TypeScript and Node strips types
natively. Nothing is transpiled ahead of time except the gateway.

## Loading it

The plugin carries both halves: its manifest declares the MCP server, and its hooks module draws
the tool's row. One flag and one folder, and nothing to register by hand:

```sh
CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1 claude --plugin-dir /home/aries/agents/packages/codemode-claude-plugin
```

`${CLAUDE_PLUGIN_ROOT}` in the manifest's `mcpServers` resolves to the plugin's own directory, so
the server is found as `../codemode-mcp/src/main.ts` wherever the repository sits. Verified by
running it under `--strict-mcp-config`, which ignores every other MCP configuration: the tool was
there and answered.

Tool id is `mcp__plugin_codemode_codemode__code`: a server the manifest declares is seated under
the plugin, so the id is `mcp__plugin_<plugin>_<server>__<tool>` and not the bare
`mcp__codemode__code` a user-scope entry would give. Anything that names the tool — the mod's
matcher, a permission rule — needs the seated id. Remove a leftover user-scope entry rather than
leaving a second `code` tool beside it:

```sh
claude mcp remove codemode --scope user
```

Reusing a server name can serve a **stale cached tool description** — the server was correct while
Claude Code showed text from several iterations earlier.

Settings edits and MCP server changes need a restart.

## The mod

It draws the `code` tool's row for every call but one that passed `showCode: false`, and nothing
else, so the hooks half can fail without touching what the tool does — but the MCP server it
declares is how the tool arrives at all, so a session without the plugin has no tool. Run
`claude plugin validate` on it after touching `hooks/` — a hooks module
that fails to load registers nothing and says nothing, and an inert plugin looks exactly like a
missing one.

The hooks module is typed against `.claude/types/claude-code.d.ts`, which `/plugin-types` writes
and which is gitignored: it is pinned to the installed Claude Code, and function hooks are early
access, so regenerate it after an update rather than editing it.

## Denied tools

The user deliberately denied most built-in tools so code mode is the only path.
In `permissions.deny`: `Bash`, `Write`, `Edit`, `Glob`, `Grep`, `NotebookEdit`,
`Artifact`, `Workflow`, `Monitor`, `LSP`, plan mode, worktrees, cron, and a few
others.

**Kept:** `mcp__plugin_codemode_codemode__code`, `Read` (the only way to see screenshots),
`Skill`, `ToolSearch`, `Agent`, `AskUserQuestion`, and the messaging internals.

### This means the code tool is a single point of failure

If the MCP server fails to start, there is no way to execute anything, **including editing the
settings that would undo it**. The escape hatch is the user editing
`~/.config/lnk/.claude/settings.json` by hand.

The plugin is now how the server arrives, so the failure has one more shape: a session started
without the plugin has no `code` tool, and there is no user-scope registration behind it any more.
Installing the plugin rather than passing `--plugin-dir` is what closes that.

The mod does not change that either way: it draws the row, and the MCP server serves the tool.
A session started without `CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1` loses the drawing and keeps the
tool.

## Related state elsewhere

- `~/.config/lnk` is the user's dotfiles repo, managed with `lnk`. It still has
  uncommitted work: the `statusline` package, `CLAUDE.md`, `settings.json`,
  the lint config, `setup.sh` and `.profile.d/exports.sh`.
- Edit tracked config **in that repo**, never at the symlink target under `~`.
