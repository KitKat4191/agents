#!/usr/bin/env node
import { codeMcpServer } from "@cloudflare/codemode/mcp";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { capabilityServer } from "./capabilities.ts";
import { description } from "./describe.ts";
import { Sandbox } from "./executor.ts";

const server = await codeMcpServer({
	server: capabilityServer(),
	executor: new Sandbox(),
	description,
});

await server.connect(new StdioServerTransport());
