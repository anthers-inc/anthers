// SPDX-License-Identifier: Apache-2.0
/**
 * Re-origin a stored local-storage URL to where this process serves `/content/*` now.
 *
 * Local URLs are absolute strings persisted in rows — thumbnails, transcodes and audio
 * outputs — but the local origin is not stable: the media fixture seeds before portless
 * assigns its named origin, and a browser session's API takes a fresh port each run. The
 * pathname still names the object, so resolve any stored local `/content/` URL through the
 * storage service at read time. CDN URLs (and every URL under S3 storage) pass through
 * untouched.
 */
import { isLocalStorage, storage } from "./index.js";
import { urlToKey } from "./keys.js";

export async function localizeStoredMediaUrl<T extends string | null | undefined>(
	value: T,
): Promise<T> {
	if (!value || !isLocalStorage) return value;
	const raw = value as string;
	let pathname: string;
	if (/^(https?:)?\/\//i.test(raw)) {
		try {
			pathname = new URL(raw, "http://local.invalid").pathname;
		} catch {
			return value;
		}
	} else if (raw.startsWith("/")) {
		pathname = raw.split("?")[0] ?? raw;
	} else {
		return value;
	}
	if (!pathname.startsWith("/content/")) return value;
	try {
		return (await storage.getUrl(urlToKey(raw))) as T;
	} catch {
		return value;
	}
}
