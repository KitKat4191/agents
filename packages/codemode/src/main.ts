#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { Sandbox } from "./executor.ts";
import { codeServer } from "./server.ts";
import { stateProvider } from "./state.ts";

const server = await codeServer(new Sandbox({ providers: [stateProvider()] }));

await server.connect(new StdioServerTransport());
