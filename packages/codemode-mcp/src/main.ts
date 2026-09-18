#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { codeServer } from "./server.ts";
import { Sandbox, sandboxProvider, stateProvider } from "codemode-sandbox";

const server = await codeServer(new Sandbox({ providers: [stateProvider(), sandboxProvider()] }));

await server.connect(new StdioServerTransport());
