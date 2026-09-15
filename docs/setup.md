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

Tool id is `mcp__codemode__code`. Changing the server name changes the tool id,
which breaks the hook matcher below. Reusing a name can also serve a **stale
cached tool description** — the server was correct while Claude Code showed
text from several iterations earlier.

## The preview hook

In `~/.config/lnk/.claude/settings.json`:

```json
{ "hooks": { "PreToolUse": [{
  "matcher": "mcp__codemode__code",
  "hooks": [{ "type": "command",
              "command": "node /home/aries/agents/packages/codemode/src/preview.ts" }]
}] } }
```

Hook script edits are live immediately; settings edits and MCP server changes
need a restart.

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

This nearly happened once: a debugging leftover in `preview.ts` returned
`updatedInput`, which rewrote the code being executed into invalid syntax on
every call. Recovery was possible only because a function declaration survived
the mangling. **Never return `updatedInput` from the preview hook.**

## Related state elsewhere

- `~/.config/lnk` is the user's dotfiles repo, managed with `lnk`. It still has
  uncommitted work: the `statusline` package, `CLAUDE.md`, `settings.json`,
  the lint config, `setup.sh` and `.profile.d/exports.sh`.
- Edit tracked config **in that repo**, never at the symlink target under `~`.
