export const description = `Run JavaScript in a sandboxed V8 isolate and return its value.

Write an async arrow function, or plain statements ending in a return, or a bare
final expression. Anything you console.log comes back alongside the result.

The sandbox has no filesystem, no network and no process. These host capabilities
are the only channel out, and host permissions still apply to each one:

{{types}}

Do the whole job in one execution. Loop, filter, join and aggregate here, then
return only the answer. Returning a large structure wastes the context this tool
exists to save.

{{example}}`;
