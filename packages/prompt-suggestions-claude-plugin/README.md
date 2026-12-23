# prompt-suggestions

Suggests a sharper version of your prompt when you pause typing. **Accept** or the up arrow takes it.

```sh
claude plugin marketplace add ariesclark/agents
claude plugin install prompt-suggestions@ariesclark
```

## Known limitation

In the Claude desktop app, suggestions don't appear while you type the first message of a new session: the app doesn't report typing to plugins until the session exists. They work from the second message on.
