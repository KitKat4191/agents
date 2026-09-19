import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { promisify } from "node:util";

import { discard, paths, provision } from "./filesystems.ts";

const run = promisify(execFile);

after(async () => {
	await discard();
});

/*
 * Writing at module scope meant every process that imported the library left a directory in
 * /tmp — test files, one-off scripts, anything. Thirty-seven of them accumulated in an hour.
 */
test("importing the library writes nothing", async () => {
	const { stdout } = await run(process.execPath, [
		"--input-type=module",
		"--eval",
		'await import("./src/index.ts"); console.log(process.pid);',
	], { cwd: join(import.meta.dirname, "..") });

	const pid = stdout.trim();

	const left = access(join(tmpdir(), `codemode-${pid}`));

	assert.match(pid, /^\d+$/u);
	await assert.rejects(left, { code: "ENOENT" });
});

test("preparing writes the scratch directory and one file per module", async () => {
	await provision();

	const scratch = await readdir(paths.scratch);
	const declared = await readdir(paths.declarations);

	assert.equal(scratch.length, 0);
	assert.deepEqual(declared.toSorted(), ["virtual-fs.d.ts"]);
});
