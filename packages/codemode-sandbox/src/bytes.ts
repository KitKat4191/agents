import { Buffer } from "node:buffer";

import { createCodec } from "./codec.ts";

export const { pack, unpack } = createCodec({
	encode: (bytes) => Buffer.from(bytes).toString("base64"),
	decode: (encoded) => new Uint8Array(Buffer.from(encoded, "base64")),
});
