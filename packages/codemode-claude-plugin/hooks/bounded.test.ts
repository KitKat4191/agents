import { describe, expect, test } from "claude-code/testing";

import { bounded } from "./bounded.ts";

describe("bounded", () => {
	test("forgets its oldest entry rather than growing for the session", () => {
		const store = bounded<number>(3);

		for (const [index, id] of ["a", "b", "c", "d"].entries()) store.set(id, index);

		expect(store.size).toBe(3);
		expect(store.get("a")).toBe(undefined);
		expect(store.get("d")).toBe(3);
	});

	test("a rewrite moves an entry to the back, so it is not the next to go", () => {
		const store = bounded<number>(2);

		store.set("a", 1);
		store.set("b", 2);
		store.set("a", 3);
		store.set("c", 4);

		expect(store.get("a")).toBe(3);
		expect(store.get("b")).toBe(undefined);
	});
});
