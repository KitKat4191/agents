import { describe, expect, mock, test } from "claude-code/testing";

const address = { port: 47_001, token: "a-token", pid: 4242 };

interface Step {
	kind: string;
	calls?: { id: number; op: string; args: unknown[] }[];
	text?: string;
	isError?: boolean;
}

/* The session the mod runs in, and the waits it makes while starting the daemon. */
function sessionBeneath(on: Parameters<typeof mock.env>[0]) {
	mock.env(on, { XDG_RUNTIME_DIR: "/run/user/1000" });
	mock.store(on, {});

	/* The mod waits for the daemon to write its address; here it is there at once. */
	on("clock.sleep", () => ({ value: undefined }));
	on("session.start", ($, e) => ({ cwd: e.cwd }));
	on("session.end", () => ({ sessionId: "a-session" }));
	on("session.id", () => ({ value: "a-session" }));
	on("tool.register", ($, e) => ({ value: { tool: `mcp__codemode__${e.name}` } }));
}

/*
 * Answers the world beneath the mod: the daemon it starts, the address it writes and the
 * steps it drives, all from memory. What the test then reads is what crossed `$`.
 */
function daemonBeneath(on: Parameters<typeof mock.env>[0], steps: Step[]) {
	const posted: unknown[] = [];
	const spawned: (readonly string[])[] = [];

	sessionBeneath(on);

	on("process.run", ($, e) => {
		spawned.push(e.argv);

		return { value: { exitCode: 0, stdout: "", stderr: "" } };
	});

	on("fs.exists", () => ({ value: true }));
	on("fs.read", ($, e) => ({
		value:
			e.path === "/run/user/1000/codemode-a-session.json"
				? JSON.stringify(address)
				: "the file's contents",
	}));

	on("http.fetch", ($, e) => {
		if (e.url.endsWith("/health")) {
			return { value: { status: 200, ok: true, headers: {}, text: `{"pid":${address.pid}}` } };
		}

		posted.push({ url: e.url, body: JSON.parse(String(e.init?.body ?? "{}")) });

		const next = e.url.endsWith("/run") ? { runId: "r1" } : (steps.shift() ?? { kind: "waiting" });

		return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(next) } };
	});

	return { posted, spawned };
}

describe("register", () => {
	test("the model is given one tool, and it is the code tool", async ($, on) => {
		const registered: unknown[] = [];

		mock.store(on, {});
		on("session.start", ($$, e) => ({ cwd: e.cwd }));
		on("tool.register", ($$, e) => {
			registered.push({ name: e.name, schema: e.inputSchema });

			return { value: { tool: `mcp__codemode__${e.name}` } };
		});

		await $.session.start({ surface: "terminal", isInteractive: true, cwd: "/work" });

		expect(registered).toEqual([
			{
				name: "code",
				schema: {
					type: "object",
					properties: {
						code: {
							type: "string",
							description: "An ES module whose default export is the function to run",
						},
					},
					required: ["code"],
				},
			},
		]);
	});

	test("a run with nothing to serve answers the model with what the daemon rendered", async ($, on) => {
		const { posted, spawned } = daemonBeneath(on, [{ kind: "done", text: "42\n", isError: false }]);

		await $.session.start({ surface: "terminal", isInteractive: true, cwd: "/work" });

		const { result } = await $.tool.call({
			tool: "mcp__codemode__code",
			code: "export default () => 42",
		});

		expect(result).toEqual([{ type: "text", text: "42\n" }]);
		expect(posted).toEqual([
			{ url: "http://127.0.0.1:47001/run", body: { code: "export default () => 42" } },
			{ url: "http://127.0.0.1:47001/step", body: { runId: "r1" } },
		]);
		expect(spawned[0]?.[0]).toBe("sh");
	});

	test("a capability call the sandbox makes is served on $, and its answer posted back", async ($, on) => {
		const { posted } = daemonBeneath(on, [
			{ kind: "calls", calls: [{ id: 1, op: "fs.read", args: ["/work/a.ts"] }] },
			{ kind: "done", text: "read it", isError: false },
		]);

		await $.session.start({ surface: "terminal", isInteractive: true, cwd: "/work" });

		const { result } = await $.tool.call({ tool: "mcp__codemode__code", code: "" });

		expect(result).toEqual([{ type: "text", text: "read it" }]);
		expect(posted.at(-1)).toEqual({
			url: "http://127.0.0.1:47001/step",
			body: { runId: "r1", answers: [{ id: 1, value: "the file's contents" }] },
		});
	});

	test("a call nothing beneath answers is refused to the sandbox, not to the model", async ($, on) => {
		const { posted } = daemonBeneath(on, [
			{ kind: "calls", calls: [{ id: 1, op: "fs.nonesuch", args: ["/work/a.ts"] }] },
			{ kind: "done", text: "carried on", isError: false },
		]);

		await $.session.start({ surface: "terminal", isInteractive: true, cwd: "/work" });

		const { result } = await $.tool.call({ tool: "mcp__codemode__code", code: "" });

		expect(result).toEqual([{ type: "text", text: "carried on" }]);
		expect(posted.at(-1)).toEqual({
			url: "http://127.0.0.1:47001/step",
			body: {
				runId: "r1",
				answers: [{ id: 1, error: "the codemode mod has no answer for fs.nonesuch" }],
			},
		});
	});

	test("a run that failed reaches the model as an error, not as a result", async ($, on) => {
		daemonBeneath(on, [{ kind: "done", text: "Error: no default export", isError: true }]);

		await $.session.start({ surface: "terminal", isInteractive: true, cwd: "/work" });

		const answered = await $.tool.call({ tool: "mcp__codemode__code", code: "6 * 7" });

		expect(answered).toEqual({ deny: "Error: no default export" });
	});

	test("a tool that is not ours passes, so the chain answers for it", async ($, on) => {
		daemonBeneath(on, []);
		on("tool.call", () => ({ result: [{ type: "text", text: "answered beneath" }] }));

		await $.session.start({ surface: "terminal", isInteractive: true, cwd: "/work" });

		const { result } = await $.tool.call({ tool: "Read", file_path: "/work/a.ts" });

		expect(result).toEqual([{ type: "text", text: "answered beneath" }]);
	});

	test("another session's end leaves this session's daemon alone", async ($, on) => {
		const { spawned } = daemonBeneath(on, [{ kind: "done", text: "42\n", isError: false }]);

		await $.session.start({ surface: "terminal", isInteractive: true, cwd: "/work" });
		await $.tool.call({ tool: "mcp__codemode__code", code: "" });
		await $.session.end({
			reason: "other",
			sessionId: "another-session",
			resume: { id: "another-session" },
		});

		expect(spawned.map((argv) => argv[0])).toEqual(["sh"]);
	});

	test("the daemon is stopped when the session ends, and forgotten with it", async ($, on) => {
		const { spawned } = daemonBeneath(on, [{ kind: "done", text: "42\n", isError: false }]);

		await $.session.start({ surface: "terminal", isInteractive: true, cwd: "/work" });
		await $.tool.call({ tool: "mcp__codemode__code", code: "" });
		await $.session.end({
			reason: "other",
			sessionId: "a-session",
			resume: { id: "a-session" },
		});

		expect(spawned.at(-1)).toEqual(["kill", "4242"]);
	});
});
