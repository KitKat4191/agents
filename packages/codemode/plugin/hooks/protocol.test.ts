import { describe, expect, test } from "claude-code/testing";

import { type Step, addressPath, runToCompletion } from "./protocol.ts";

/* Answers each post in turn: /run gives the id, every /step the next of these. */
function daemon(steps: Step[]) {
	const posted: { path: string; payload: unknown }[] = [];

	return {
		posted,
		post: (path: string, payload: unknown) => {
			posted.push({ path, payload });

			const next = path === "/run" ? { runId: "r1" } : (steps.shift() ?? { kind: "waiting" });

			return Promise.resolve(next as unknown as Record<string, unknown>);
		},
	};
}

describe("protocol", () => {
	test("a run that needs nothing is one post and its answer", async () => {
		const { post, posted } = daemon([{ kind: "done", text: "42\n", isError: false }]);

		const outcome = await runToCompletion({
			post,
			serve: () => Promise.reject(new Error("nothing should have been served")),
			code: "export default () => 42",
		});

		expect(outcome).toEqual({ text: "42\n", isError: false });
		expect(posted).toEqual([
			{ path: "/run", payload: { code: "export default () => 42" } },
			{ path: "/step", payload: { runId: "r1" } },
		]);
	});

	test("every call a step hands up is served, and its answers go back with the run", async () => {
		const served: string[] = [];
		const { post, posted } = daemon([
			{
				kind: "calls",
				calls: [
					{ id: 1, op: "fs.read", args: ["/a.ts"] },
					{ id: 2, op: "fs.exists", args: ["/b.ts"] },
				],
			},
			{ kind: "waiting" },
			{ kind: "done", text: "done", isError: false },
		]);

		const outcome = await runToCompletion({
			post,
			serve: (call) => {
				served.push(call.op);

				return Promise.resolve({ id: call.id, value: call.op === "fs.read" ? "body" : true });
			},
			code: "",
		});

		expect(outcome).toEqual({ text: "done", isError: false });
		expect(served).toEqual(["fs.read", "fs.exists"]);
		expect(posted.map((each) => each.payload)).toEqual([
			{ code: "" },
			{ runId: "r1" },
			{
				runId: "r1",
				answers: [
					{ id: 1, value: "body" },
					{ id: 2, value: true },
				],
			},
			{ runId: "r1", answers: [] },
		]);
	});

	test("an error from the run is carried, not thrown", async () => {
		const { post } = daemon([{ kind: "done", text: "Error: no default export", isError: true }]);

		const outcome = await runToCompletion({
			post,
			serve: () => Promise.reject(new Error("nothing to serve")),
			code: "",
		});

		expect(outcome).toEqual({ text: "Error: no default export", isError: true });
	});

	test("a daemon's address is private to the user and named for the session", () => {
		expect(addressPath({ runtimeDir: "/run/user/1000/", sessionId: "abc-123" })).toBe(
			"/run/user/1000/codemode-abc-123.json",
		);
		expect(addressPath({ runtimeDir: undefined, sessionId: "abc-123" })).toBe(
			"/tmp/codemode-abc-123.json",
		);
	});
});
