import type { Dirent, Stats } from "node:fs";
import {
	access,
	appendFile,
	cp,
	glob,
	lstat,
	mkdir,
	readFile,
	readdir,
	readlink,
	realpath,
	rename,
	rm,
	stat,
	symlink,
	writeFile,
} from "node:fs/promises";
import { dirname, resolve } from "node:path";

import type { FileSystem, FsStat } from "@cloudflare/shell";

function entryType(node: Pick<Stats, "isDirectory" | "isSymbolicLink">) {
	if (node.isDirectory()) return "directory" as const;
	if (node.isSymbolicLink()) return "symlink" as const;
	return "file" as const;
}

function describe(stats: Stats): FsStat {
	return { type: entryType(stats), size: stats.size, mtime: stats.mtime, mode: stats.mode };
}

function byName<Entry extends { name: string }>(entries: Entry[]): Entry[] {
	return entries.toSorted((left, right) => left.name.localeCompare(right.name));
}

/*
 * The host disk behind @cloudflare/shell's state.* operations. Their own two
 * FileSystem implementations are virtual — in-memory, and a SQLite-backed
 * Workspace — so this adapter is what puts the whole stdlib on real files.
 */
export class NodeFileSystem implements FileSystem {
	readFile(path: string): Promise<string> {
		return readFile(path, "utf8");
	}

	readFileBytes(path: string): Promise<Uint8Array> {
		return readFile(path);
	}

	async writeFile(path: string, content: string): Promise<void> {
		await this.#createParent(path);
		await writeFile(path, content, "utf8");
	}

	async writeFileBytes(path: string, content: Uint8Array): Promise<void> {
		await this.#createParent(path);
		await writeFile(path, content);
	}

	async appendFile(path: string, content: string | Uint8Array): Promise<void> {
		await this.#createParent(path);
		await appendFile(path, content);
	}

	async exists(path: string): Promise<boolean> {
		try {
			await access(path);
			return true;
		} catch {
			return false;
		}
	}

	async stat(path: string): Promise<FsStat> {
		return describe(await stat(path));
	}

	async lstat(path: string): Promise<FsStat> {
		return describe(await lstat(path));
	}

	async mkdir(path: string, options?: { recursive?: boolean }): Promise<void> {
		await mkdir(path, options);
	}

	async readdir(path: string): Promise<string[]> {
		const names = await readdir(path);

		return names.toSorted((left, right) => left.localeCompare(right));
	}

	async readdirWithFileTypes(
		path: string,
	): Promise<{ name: string; type: ReturnType<typeof entryType> }[]> {
		const entries: Dirent[] = await readdir(path, { withFileTypes: true });

		return byName(entries.map((entry) => ({ name: entry.name, type: entryType(entry) })));
	}

	async rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void> {
		await rm(path, options);
	}

	async cp(source: string, destination: string, options?: { recursive?: boolean }): Promise<void> {
		await cp(source, destination, options);
	}

	async mv(source: string, destination: string): Promise<void> {
		await rename(source, destination);
	}

	async symlink(target: string, linkPath: string): Promise<void> {
		await symlink(target, linkPath);
	}

	readlink(path: string): Promise<string> {
		return readlink(path);
	}

	realpath(path: string): Promise<string> {
		return realpath(path);
	}

	resolvePath(base: string, path: string): string {
		return resolve(base, path);
	}

	async glob(pattern: string): Promise<string[]> {
		const matches = await Array.fromAsync(glob(pattern));

		return matches
			.map((match) => resolve(match))
			.toSorted((left, right) => left.localeCompare(right));
	}

	async #createParent(path: string): Promise<void> {
		await mkdir(dirname(path), { recursive: true });
	}
}
