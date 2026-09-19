import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { test } from "node:test";

import { createCodec, plain } from "./codec.ts";

const { pack, unpack } = createCodec({
	encode: (bytes) => Buffer.from(bytes).toString("base64"),
	decode: (encoded) => new Uint8Array(Buffer.from(encoded, "base64")),
});

const bytes = new Uint8Array([104, 105]);
const tagged = { "codemode/bytes": "aGk=" };

test("packs bytes as the tag the other side reads", () => {
	assert.deepEqual(pack(bytes), tagged);
});

test("unpacks the tag back to the bytes it stood for", () => {
	assert.deepEqual(unpack(tagged), bytes);
});

test("walks into a plain object and an array alike", () => {
	assert.deepEqual(pack({ outer: [{ inner: bytes }] }), { outer: [{ inner: tagged }] });
	assert.deepEqual(unpack({ outer: [{ inner: tagged }] }), { outer: [{ inner: bytes }] });
});

/* A Date is not a plain object, so JSON keeps sending it the way it always has. */
test("leaves a value the codec does not own alone", () => {
	const date = new Date("2026-01-01T00:00:00.000Z");

	assert.equal(pack(date), date);
	assert.equal(pack("hi"), "hi");
	assert.equal(pack(7), 7);
	assert.equal(pack(null), null);
});

test("recognises only a plain object as one it may walk into", () => {
	assert.equal(plain({}), true);
	assert.equal(plain(Object.create(null)), true);
	assert.equal(plain(new Date()), false);
	assert.equal(plain([]), false);
	assert.equal(plain(null), false);
	assert.equal(plain("hi"), false);
});
