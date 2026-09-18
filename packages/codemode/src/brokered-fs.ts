import { basename, dirname, matchesGlob, resolve } from "node:path";

import type { FileSystem, FsStat } from "@cloudflare/shell";

import type { Ask, BrokerEntry, BrokerKind, BrokerRunInit } from "./broker.ts";

/* Printed after the listing so a cut-short answer is a failure rather than a short one. */
const found = "__found__";

/*
 * $.fs names three kinds and a symlink is none of them, so anything that is neither a file
 * nor a directory reads as one — which is what it is, wherever the distinction is load-bearing.
 */
type EntryType = "file" | "directory" | "symlink";

function entryType(kind: BrokerKind): EntryType {
	if (kind === "file") return "file";

	return kind === "dir" ? "directory" : "symlink";
}

function byName<Entry extends { name: string }>(entries: Entry[]): Entry[] {
	return entries.toSorted((left, right) => left.name.localeCompare(right.name));
}

/*
 * Where a pattern stops being literal: find walks from here, which is the whole of what
 * keeps a glob from listing the disk.
 */
function staticPrefix(pattern: string): string {
	const literal = pattern.split(/[*?[{]/u, 1)[0] ?? pattern;

	if (literal === pattern) return pattern;

	return literal.includes("/") ? literal.slice(0, literal.lastIndexOf("/") + 1) : "/";
}

/*
 * Find's -path takes an fnmatch pattern, whose * crosses directories, so a doubled star and
 * its slash collapse to one star and a pattern matching no directory at all still matches.
 * Braces fnmatch cannot express, so a pattern holding them is narrowed by nothing here and
 * the exact match below does the whole of the work.
 */
function findPattern(pattern: string): string | undefined {
	if (pattern.includes("{")) return undefined;

	return pattern.replaceAll("**/", "*").replaceAll("**", "*");
}

/*
 * @cloudflare/shell's FileSystem over calls the mod answers on `$`: reads, writes,
 * listings and stats are $.fs, and everything that noun has no member for is the command
 * that performs it, through $.process.run. Nothing here reaches a disk of its own.
 */
export class BrokeredFileSystem implements FileSystem {
	readonly #ask: Ask;

	constructor(ask: Ask) {
		this.#ask = ask;
	}

	readFile(path: string): Promise<string> {
		return this.#ask("fs.read", path);
	}

	async readFileBytes(path: string): Promise<Uint8Array> {
		const encoded = await this.#run(["sh", "-c", 'base64 < "$1"', "sh", path]);

		return Uint8Array.from(Buffer.from(encoded.replaceAll(/\s+/gu, ""), "base64"));
	}

	writeFile(path: string, content: string): Promise<void> {
		return this.#ask("fs.write", path, content);
	}

	async writeFileBytes(path: string, content: Uint8Array): Promise<void> {
		await this.#run(["sh", "-c", 'base64 -d > "$1"', "sh", path], {
			stdin: Buffer.from(content).toString("base64"),
		});
	}

	async appendFile(path: string, content: string | Uint8Array): Promise<void> {
		if (typeof content === "string") {
			await this.#run(["sh", "-c", 'cat >> "$1"', "sh", path], { stdin: content });
			return;
		}

		await this.#run(["sh", "-c", 'base64 -d >> "$1"', "sh", path], {
			stdin: Buffer.from(content).toString("base64"),
		});
	}

	exists(path: string): Promise<boolean> {
		return this.#ask("fs.exists", path);
	}

	async stat(path: string): Promise<FsStat> {
		const { kind, size, mtimeMs } = await this.#ask("fs.stat", path);

		return { type: entryType(kind), size, mtime: new Date(mtimeMs) };
	}

	/*
	 * $.fs.stat follows the link, so the entry's own kind and size come from the listing of
	 * its parent, which names each entry as it is.
	 */
	async lstat(path: string): Promise<FsStat> {
		const entries = await this.#ask("fs.list", dirname(path));
		const entry = entries.find((candidate: BrokerEntry) => candidate.name === basename(path));

		if (!entry) throw new Error(`ENOENT: no such file or directory, lstat '${path}'`);

		const mtime = await this.#ask("fs.stat", path).then(
			({ mtimeMs }) => new Date(mtimeMs),
			() => new Date(0),
		);

		return { type: entryType(entry.kind), size: entry.size, mtime };
	}

	async mkdir(path: string, options?: { recursive?: boolean }): Promise<void> {
		await this.#run(["mkdir", ...(options?.recursive === true ? ["-p"] : []), path]);
	}

	async readdir(path: string): Promise<string[]> {
		const entries = await this.#ask("fs.list", path);

		return entries
			.map((entry: BrokerEntry) => entry.name)
			.toSorted((left, right) => left.localeCompare(right));
	}

	async readdirWithFileTypes(path: string): Promise<{ name: string; type: EntryType }[]> {
		const entries = await this.#ask("fs.list", path);

		return byName(
			entries.map((entry: BrokerEntry) => ({ name: entry.name, type: entryType(entry.kind) })),
		);
	}

	async rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void> {
		await this.#run([
			"rm",
			...(options?.recursive === true ? ["-r"] : []),
			...(options?.force === true ? ["-f"] : []),
			path,
		]);
	}

	async cp(source: string, destination: string, options?: { recursive?: boolean }): Promise<void> {
		await this.#run(["cp", ...(options?.recursive === true ? ["-R"] : []), source, destination]);
	}

	async mv(source: string, destination: string): Promise<void> {
		await this.#run(["mv", source, destination]);
	}

	async symlink(target: string, linkPath: string): Promise<void> {
		await this.#run(["ln", "-s", target, linkPath]);
	}

	async readlink(path: string): Promise<string> {
		const target = await this.#run(["readlink", path]);

		return target.trim();
	}

	async realpath(path: string): Promise<string> {
		const resolved = await this.#run(["realpath", path]);

		return resolved.trim();
	}

	resolvePath(base: string, path: string): string {
		return resolve(base, path);
	}

	/*
	 * One walk rather than a listing per directory: find crosses the tree in the host's own
	 * process, and the exact pattern is applied here, to what it printed.
	 */
	async glob(pattern: string): Promise<string[]> {
		const root = staticPrefix(pattern);
		const prefilter = findPattern(pattern);
		const script = prefilter === undefined ? "find \"$1\"" : 'find "$1" -path "$2"';
		const printed = await this.#run([
			"sh",
			"-c",
			`${script}; printf "\\n${found}"`,
			"sh",
			root,
			...(prefilter === undefined ? [] : [prefilter]),
		]);

		if (!printed.endsWith(`\n${found}`)) {
			throw new Error(
				`the host cut the listing of ${root} short; narrow the pattern ${pattern} to fewer paths`,
			);
		}

		return printed
			.slice(0, -(found.length + 1))
			.split("\n")
			.filter((path) => path !== "" && matchesGlob(path, pattern))
			.toSorted((left, right) => left.localeCompare(right));
	}

	async #run(argv: readonly string[], init?: BrokerRunInit): Promise<string> {
		const { exitCode, stdout, stderr } =
			init === undefined
				? await this.#ask("process.run", argv)
				: await this.#ask("process.run", argv, init);

		if (exitCode !== 0) throw new Error(stderr.trim() || `${argv[0]} exited ${exitCode}`);

		return stdout;
	}
}
