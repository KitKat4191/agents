import { createCodec } from "../../codec.ts";

export const { pack, unpack } = createCodec({
	encode: (bytes) => bytes.toBase64(),
	decode: (encoded) => Uint8Array.fromBase64(encoded),
});
