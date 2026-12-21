// SPDX-License-Identifier: Apache-2.0
/**
 * Local filesystem storage implementation for development.
 *
 * Files are stored in the session's upload directory (`localContentRoot()`, which every
 * `scripts/session.ts` session sets and removes), and served by the middleware at /content/*.
 */

import { randomUUID } from "node:crypto";
import type { Dirent } from "node:fs";
import { existsSync } from "node:fs";
import { access, copyFile, mkdir, readdir, rename, rm, stat, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { localContentRoot } from "@anthers/db/content-root";
import { localOrigin } from "../../lib/local-origin.js";
import { assertServableKey } from "./acl.js";
import type { StorageService } from "./types.js";

/**
 * Base URL for serving local files: the API that serves `/content/*`.
 *
 * ⚠️ **`PORTLESS_URL` comes first, then `API_PORT` over `PORT`.** Under portless the API's
 * reachable origin is its named https host, not the ephemeral loopback port it listens on.
 * In a browser test session the API sits on a free port that only `API_PORT` names — `PORT`
 * there would be nothing, or the fixture script's own. A URL minted with the wrong origin
 * points every player at a server the page cannot reach.
 */
function getBaseUrl(): string {
	return localOrigin();
}

export class LocalStorageService implements StorageService {
	async upload(
		key: string,
		body: Buffer | Uint8Array,
		_contentType: string,
		// Ignored: /content serves everything unsigned in dev. Worth knowing when
		// reasoning about a leak — an ACL mistake is invisible locally and only shows
		// up against S3, which is why the delivery tests assert URLs at the API layer.
		_acl?: "public" | "private",
	): Promise<string> {
		const filePath = join(localContentRoot(), key);
		await mkdir(dirname(filePath), { recursive: true });
		await Bun.write(filePath, body);
		return key;
	}

	async downloadToTemp(key: string): Promise<string> {
		const sourcePath = join(localContentRoot(), key);
		const ext = key.includes(".") ? `.${key.split(".").pop()}` : "";
		const tempPath = join(tmpdir(), `local_dl_${randomUUID()}${ext}`);
		await copyFile(sourcePath, tempPath);
		return tempPath;
	}

	async read(key: string): Promise<Uint8Array | null> {
		const file = Bun.file(join(localContentRoot(), key));
		if (!(await file.exists())) return null;
		return new Uint8Array(await file.arrayBuffer());
	}

	async size(key: string): Promise<number | null> {
		const file = Bun.file(join(localContentRoot(), key));
		if (!(await file.exists())) return null;
		return file.size;
	}

	async readRange(key: string, offset: number, length: number): Promise<Uint8Array | null> {
		const file = Bun.file(join(localContentRoot(), key));
		if (!(await file.exists())) return null;
		if (length <= 0) return new Uint8Array(0);
		// Bun.file().slice() is lazy — it describes the range and only the sliced bytes are
		// read when it is realized, so this never materializes the whole file.
		return new Uint8Array(await file.slice(offset, offset + length).arrayBuffer());
	}

	async getUrl(
		key: string,
		_opts?: { signed?: boolean; expiresIn?: number; download?: string },
	): Promise<string> {
		// 🚨 Refused here as well as in S3, and it matters MORE here: `/content` is served
		// unsigned by the static middleware, so in local mode a quarantined object under
		// CONTENT_ROOT is reachable by anyone who can guess the path. The middleware itself
		// refuses the prefix too (`index.ts`) — this is the half that stops us handing the
		// address out in the first place.
		assertServableKey(key);
		// Local dev — no signing, just return a URL the static middleware serves
		return `${getBaseUrl()}/content/${key}`;
	}

	/**
	 * The object's own path: in local mode a streaming tool reads the file where it lies,
	 * rather than fetching a URL this process would then have to be serving. The same
	 * servable-key refusal applies — the path is the object, quarantine or not.
	 */
	async readableInput(key: string, _opts?: { expiresIn?: number }): Promise<string> {
		assertServableKey(key);
		return join(localContentRoot(), key);
	}

	/**
	 * The directories under the path, as fully-qualified child prefixes — `prefix` plus
	 * each directory's name, matching the S3 shape's `CommonPrefixes` output. An absent
	 * parent enumerates empty: a sweep asks about creators that may never have created
	 * a video.
	 */
	async listChildPrefixes(prefix: string): Promise<string[]> {
		try {
			const entries = await readdir(join(localContentRoot(), prefix), { withFileTypes: true });
			return entries.filter((e) => e.isDirectory()).map((e) => `${prefix}${e.name}/`);
		} catch {
			// ENOENT and any other read trouble: nothing under this prefix.
			return [];
		}
	}

	/** Every file under the prefix, walked recursively. Directories yield nothing on their own. */
	async listKeys(prefix: string): Promise<string[]> {
		const out: string[] = [];
		const walk = async (relative: string) => {
			let entries: Dirent[];
			try {
				entries = await readdir(join(localContentRoot(), relative), { withFileTypes: true });
			} catch {
				return;
			}
			for (const entry of entries) {
				const child = `${relative}${entry.name}`;
				if (entry.isDirectory()) await walk(`${child}/`);
				else if (entry.isFile()) out.push(child);
			}
		};
		await walk(prefix.endsWith("/") ? prefix : `${prefix}/`);
		return out;
	}

	/**
	 * Local mode runs no multipart sessions — its uploads are small and go over the
	 * direct endpoint whole. The session route decides by backend before reaching any
	 * of these, so these throws mean a caller bug rather than a user-facing failure.
	 */
	async createMultipartUpload(): Promise<{ uploadId: string }> {
		throw new Error("multipart sessions are not available in local mode");
	}
	async getPresignedPartUrl(): Promise<string> {
		throw new Error("multipart sessions are not available in local mode");
	}
	async listMultipartParts(): Promise<Array<{ number: number; etag: string }>> {
		throw new Error("multipart sessions are not available in local mode");
	}
	async completeMultipartUpload(): Promise<void> {
		throw new Error("multipart sessions are not available in local mode");
	}
	async abortMultipartUpload(): Promise<void> {
		throw new Error("multipart sessions are not available in local mode");
	}

	/** Copy on disk, creating the destination directory. False when the source is absent. */
	async copy(fromKey: string, toKey: string): Promise<boolean> {
		if (fromKey === toKey) return true;
		const from = join(localContentRoot(), fromKey);
		const to = join(localContentRoot(), toKey);
		try {
			await access(from);
		} catch {
			return false;
		}
		await mkdir(dirname(to), { recursive: true });
		await copyFile(from, to);
		return true;
	}

	/** Rename on disk, creating the destination directory. False when the source is absent. */
	async move(fromKey: string, toKey: string): Promise<boolean> {
		if (fromKey === toKey) return true;
		const from = join(localContentRoot(), fromKey);
		const to = join(localContentRoot(), toKey);
		try {
			await access(from);
		} catch {
			return false;
		}
		await mkdir(dirname(to), { recursive: true });
		await rename(from, to);
		return true;
	}

	async getPresignedUploadUrl(
		key: string,
		_contentType: string,
		_acl: "public" | "private",
		_expiresIn?: number,
	): Promise<{ url: string; headers: Record<string, string> }> {
		assertServableKey(key);
		// In local mode, there's no S3 to presign against.
		// Return the direct-upload endpoint URL so the client can POST the file.
		// No headers: the ACL is meaningless here — `/content` serves everything
		// unsigned, which is exactly why an ACL mistake is invisible in local dev.
		return { url: `${getBaseUrl()}/api/content/media-upload/direct`, headers: {} };
	}

	async delete(key: string): Promise<void> {
		try {
			await unlink(join(localContentRoot(), key));
		} catch (err: unknown) {
			// Ignore "file not found" — delete is idempotent
			if (err instanceof Error && "code" in err && (err as NodeJS.ErrnoException).code === "ENOENT")
				return;
			throw err;
		}
	}

	async deletePrefix(prefix: string): Promise<void> {
		// A prefix maps to a directory on disk; remove it recursively. Idempotent.
		await rm(join(localContentRoot(), prefix), { recursive: true, force: true });
	}

	/** Sum every file's size under the prefix, from the directory. Read-only, idempotent. */
	async prefixSize(prefix: string): Promise<number> {
		const dir = join(localContentRoot(), prefix);
		if (!existsSync(dir)) return 0;
		let total = 0;
		const stack = [dir];
		while (stack.length > 0) {
			const current = stack.pop()!;
			for (const entry of await readdir(current, { withFileTypes: true })) {
				const path = join(current, entry.name);
				if (entry.isDirectory()) stack.push(path);
				else total += (await stat(path)).size;
			}
		}
		return total;
	}

	async exists(key: string): Promise<boolean> {
		try {
			await access(join(localContentRoot(), key));
			return true;
		} catch {
			return false;
		}
	}

	/** Get the absolute filesystem path for a key (used by serveStatic) */
	getAbsolutePath(key: string): string {
		return join(localContentRoot(), key);
	}

	/** Get the content root directory (for serveStatic configuration) */
	static getContentRoot(): string {
		return localContentRoot();
	}
}
