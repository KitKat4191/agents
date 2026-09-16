#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { Sandbox } from "./executor.ts";
import { codeServer } from "./server.ts";
import { sandboxProvider, stateProvider } from "./filesystems.ts";

const server = await codeServer(new Sandbox({ providers: [stateProvider(), sandboxProvider()] }));

await server.connect(new StdioServerTransport());
