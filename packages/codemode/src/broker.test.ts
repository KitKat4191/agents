import assert from "node:assert/strict";
import { test } from "node:test";

import { Broker } from "./broker.ts";

type Settled<Value> = "pending" | { value: Value } | { error: string };

function settled<Value>(promise: Promise<Value>): Promise<Settled<Value>> {
	return Promise.race([
		promise.then(
			(value) => ({ value }),
			(error: Error) => ({ error: error.message }),
		),
		new Promise<"pending">((resolve) => {
			setImmediate(() => resolve("pending"));
		}),
	]);
}

test("an ask waits until it is answered", async () => {
	const broker = new Broker();
	const asked = broker.ask("fs.read", "/a.ts");

	assert.equal(await settled(asked), "pending");

	broker.settle([{ id: 1, value: "contents" }]);

	assert.equal(await asked, "contents");
});

test("take hands out every queued call once, with its operation and arguments", () => {
	const broker = new Broker();

	void broker.ask("fs.read", "/a.ts");
	void broker.ask("process.run", ["git", "status"], { cwd: "/repo" });

	assert.deepEqual(broker.take(), [
		{ id: 1, op: "fs.read", args: ["/a.ts"] },
		{ id: 2, op: "process.run", args: [["git", "status"], { cwd: "/repo" }] },
	]);
	assert.deepEqual(broker.take(), []);
});

test("an answered error rejects the ask with its message", async () => {
	const broker = new Broker();
	const asked = broker.ask("fs.read", "/missing.ts");

	broker.settle([{ id: 1, error: "ENOENT: no such file or directory" }]);

	assert.deepEqual(await settled(asked), { error: "ENOENT: no such file or directory" });
});

test("concurrent asks are taken together and answered independently", async () => {
	const broker = new Broker();
	const first = broker.ask("fs.read", "/a.ts");
	const second = broker.ask("fs.read", "/b.ts");

	assert.equal(broker.take().length, 2);

	broker.settle([{ id: 2, value: "b" }]);

	assert.equal(await settled(first), "pending");
	assert.equal(await second, "b");
});

test("waiting resolves at once when a call is already queued", async () => {
	const broker = new Broker();

	void broker.ask("fs.exists", "/a.ts");

	assert.deepEqual(await settled(broker.waitForWork()), { value: undefined });
});

test("waiting resolves when the next ask arrives", async () => {
	const broker = new Broker();
	const waited = broker.waitForWork();

	assert.equal(await settled(waited), "pending");

	void broker.ask("fs.exists", "/a.ts");

	assert.deepEqual(await settled(waited), { value: undefined });
});

test("answering a call that was never asked is a protocol fault", () => {
	const broker = new Broker();

	assert.throws(() => broker.settle([{ id: 7, value: "" }]), {
		message: "no capability call with id 7",
	});
});
