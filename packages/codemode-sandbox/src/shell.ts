import { exec } from "node:child_process";
import { promisify } from "node:util";

import type { ResolvedProvider } from "./executor.ts";
import { exportable } from "./exportable.ts";
import { publish } from "./filesystems.ts";

const run = promisify(exec);

interface Shell {
	stdout: string;
	stderr: string;
	exitCode: number;
}

/* A command that fails still answers: its output is on the failure, beside the code it exited on. */
async function sh({ command, cwd }: { command: string; cwd?: string }): Promise<Shell> {
	try {
		const { stdout, stderr } = await run(command, { cwd: cwd ?? process.cwd() });

		return { stdout, stderr, exitCode: 0 };
	} catch (error) {
		const failure = error as { stdout?: string; stderr?: string; code?: number };

		return { stdout: failure.stdout ?? "", stderr: failure.stderr ?? "", exitCode: failure.code ?? 1 };
	}
}

/* The width @cloudflare/shell rules its own section banners to, so all three read as one set. */
const bannerWidth = 77;

const heading = "// ── codemode object ";

const types = [
	heading + "─".repeat(bannerWidth - heading.length),
	"",
	"// Every method takes a single object argument, e.g. codemode.sh({ command }).",
	"",
	"declare const codemode: {",
	"  /** Run a shell command on the host and return its stdout, stderr and exit code. */",
	"  sh(args: {",
	"    /** Command line, interpreted by sh. */",
	"    command: string;",
	"    /** Absolute working directory. Defaults to the directory the server runs in. */",
	"    cwd?: string;",
	"  }): Promise<{",
	"    stdout: string;",
	"    stderr: string;",
	"    /** 0 when the command succeeded, otherwise the code it exited on. */",
	"    exitCode: number;",
	"  }>;",
	"};",
	"",
].join("\n");

export function shellProvider(): ResolvedProvider {
	return { name: "codemode", fns: { sh: (...args) => sh(args[0] as { command: string; cwd?: string }) } };
}

const methods = exportable(Object.keys(shellProvider().fns));

await publish({
	name: "virtual:codemode",
	namespace: "codemode",
	description: "A shell on the host, for what the two filesystems cannot do.",
	types,
	methods,
});
