import { STATE_TYPES as stateTypes } from "@cloudflare/shell";

export const description = `Run JavaScript in a sandboxed V8 isolate and return its value.

Write an async arrow function, or plain statements ending in a return, or a bare
final expression. Anything you console.log comes back alongside the result.

The sandbox has no filesystem, no network and no process. Two host objects are the
only channel out, and host permissions still apply to every call.

\`state\` is the host filesystem. One call searches, globs, diffs or rewrites a whole
tree, so prefer it to a shell command that does the same. Every method takes a single
object argument, and every path is absolute.
${stateTypes}
\`codemode\` is the fallback for what \`state\` cannot do:

{{types}}

Do the whole job in one execution. Loop, filter, join and aggregate here, then
return only the answer. Returning a large structure wastes the context this tool
exists to save.

{{example}}`;
