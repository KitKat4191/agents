#!/usr/bin/env node
import { Daemon } from "./daemon.ts";
import { Sandbox } from "./executor.ts";
import { brokeredProviders, publish, sandboxProvider, shellModule } from "./filesystems.ts";

const timeoutMs = 120_000;
const idleMs = 3_600_000;
const idleCheckMs = 60_000;

const addressFile = process.argv.at(2);

if (addressFile === undefined) {
	process.stderr.write("usage: daemon-main.ts <address-file>\n");
	process.exit(2);
}

const sandbox = new Sandbox({ timeoutMs, providers: [sandboxProvider()] });

await publish(shellModule);

const daemon = new Daemon({
	execute: (code, ask) => sandbox.execute(code, brokeredProviders(ask, timeoutMs)),
	addressFile,
});

async function stop(): Promise<never> {
	await daemon.stop();
	await sandbox.dispose();
	process.exit(0);
}

process.on("SIGTERM", () => void stop());
process.on("SIGINT", () => void stop());

/* A session that ends without stopping its daemon leaves one behind; this is what collects it. */
setInterval(() => {
	if (daemon.idleFor() >= idleMs) void stop();
}, idleCheckMs).unref();

await daemon.start();
