#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { codeServer } from "./server.ts";
import { Sandbox, fsProvider } from "codemode-sandbox";

const server = await codeServer(new Sandbox({ providers: [fsProvider()] }));

await server.connect(new StdioServerTransport());
