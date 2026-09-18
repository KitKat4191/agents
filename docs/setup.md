# Setup and host wiring

Most of what makes this work lives **outside this repo**, in the user's Claude
Code configuration. A successor needs to know it exists.

## Build before running

`dist/gateway.js` is gitignored but required at runtime.

```sh
pnpm install
pnpm run build      # esbuild bundles src/gateway.js for the workerd target
pnpm run test       # builds first, then node --test
pnpm run typecheck
pnpm exec oxlint --format default packages
```

Requires Node 24 or later; the source is TypeScript and Node strips types
natively. Nothing is transpiled ahead of time except the gateway.

## MCP registration

User scope, in `~/.claude.json`:

```sh
claude mcp add-json --scope user codemode \
  '{"type":"stdio","command":"node","args":["/home/aries/agents/packages/codemode/src/main.ts"]}'
```

Tool id is `mcp__codemode__code`. Reusing a server name can serve a **stale
cached tool description** — the server was correct while Claude Code showed
text from several iterations earlier.

Settings edits and MCP server changes need a restart.

## Loading the mod

The plugin is `packages/codemode/plugin`, and function hooks are early access, so both the
flag and the folder have to be named:

```sh
CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1 claude --plugin-dir /home/aries/agents/packages/codemode/plugin
```

Add `--strict-mcp-config` while the MCP server is still registered: both front ends
register a tool called `mcp__codemode__code`, and only one of them should be answering.

The plugin's name is what the tool is called, so it stays `codemode` — the existing
`permissions.allow` entry for `mcp__codemode__code` covers the mod unchanged.

The daemon starts on the first call, not at session start, and stops at `session.end`. It
writes `$XDG_RUNTIME_DIR/codemode-<session id>.json` (mode 600, holding the port and the
token that authorizes every request); if a session is killed before its `session.end`, the
daemon exits on its own after an hour idle.

The hooks module is typed against `.claude/types/claude-code.d.ts`, which `/plugin-types`
writes and which is gitignored: it is pinned to the installed Claude Code, and function
hooks are early access, so regenerate it after an update rather than editing it.

**The mod needs `node` on `PATH`** as Claude Code's own process sees it, and a built
`dist/gateway.js` in the package — the daemon is `node packages/codemode/src/daemon-main.ts`.

## Denied tools

The user deliberately denied most built-in tools so code mode is the only path.
In `permissions.deny`: `Bash`, `Write`, `Edit`, `Glob`, `Grep`, `NotebookEdit`,
`Artifact`, `Workflow`, `Monitor`, `LSP`, plan mode, worktrees, cron, and a few
others.

**Kept:** `mcp__codemode__code`, `Read` (the only way to see screenshots),
`Skill`, `ToolSearch`, `Agent`, `AskUserQuestion`, and the messaging internals.

### This means the code tool is a single point of failure

If the MCP server fails to start, there is no way to execute anything,
**including editing the settings that would undo it**. The escape hatch is the
user editing `~/.config/lnk/.claude/settings.json` by hand.

The mod is the same risk with one more way to trip it: a hooks module loads only under
`CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1`, so a session started without the flag has no `code`
tool at all, and a hooks module that fails to load registers nothing and says nothing. Keep
the MCP server registered until the mod has earned the place, and run
`claude plugin validate` after touching `hooks/` — an inert plugin looks exactly like a
missing one.

## Related state elsewhere

- `~/.config/lnk` is the user's dotfiles repo, managed with `lnk`. It still has
  uncommitted work: the `statusline` package, `CLAUDE.md`, `settings.json`,
  the lint config, `setup.sh` and `.profile.d/exports.sh`.
- Edit tracked config **in that repo**, never at the symlink target under `~`.
