# prompt-suggestions

A Claude Code plugin that suggests a sharper version of your prompt while you type, in its domain's
precise terms.

Pause for half a second and the suggestion streams in above the prompt box, drawn as a diff against
your draft. To take it, press **Accept**, or the up arrow with the cursor at the end of your draft.
Keep typing and it updates. Nothing is sent until you send it.

Drafts under 12 characters and slash commands get no suggestion.

## Install

The plugin is served from the `agents` marketplace in this repository. The repository is private, so
you need read access to it and a git credential for github.com on your machine (an SSH key, or
`gh auth login` followed by `gh auth setup-git`).

**In a Claude Code terminal session:**

```
/plugin install prompt-suggestions --marketplace ariesclark/agents
```

**From a shell:**

```sh
claude plugin install prompt-suggestions --marketplace ariesclark/agents
```

**In the desktop app:** click **+** next to the prompt box, then **Plugins**, then **Add marketplace**.
Enter `ariesclark/agents`, then choose **Add plugin**.

If a session was already open, run `/reload-plugins` in it.

## Update and uninstall

```sh
claude plugin marketplace update agents
claude plugin update prompt-suggestions@agents
```

```sh
claude plugin uninstall prompt-suggestions@agents
```

Uninstalling deletes your saved suggestions too; add `--keep-data` to keep them.

## What it uses

- **Model calls:** each pause usually makes two calls on your account: one reads the conversation to
  work out what your words refer to, the other writes the suggestion with your session's model.
- **Saved data:** each suggestion is saved with your draft as a JSON file on your machine, in
  `rewrites/` under the plugin's data folder in `~/.claude/plugins/data`. If you accept one, the file
  also records whether you sent it unchanged or edited it, with the text you sent.
