// SPDX-License-Identifier: Apache-2.0
/**
 * Cursor and limit helpers for the bounded listings.
 *
 * A cursor is opaque base64url JSON carrying the ordering tuple of the last row of a page;
 * each route validates its own shape so a hand-edited cursor is a 400 rather than a silent
 * reinterpretation. A missing or empty limit keeps the route's default; a positive integer
 * is capped at the route's maximum, matching `GET /posts`'s cursor contract.
 */
export const LISTING_DEFAULT_LIMIT = 50;
export const LISTING_MAX_LIMIT = 100;

/** Decode a cursor query value; null when absent, "invalid" when malformed. */
export function readCursor(
	raw: string | undefined | null,
): Record<string, unknown> | null | "invalid" {
	if (raw == null || raw === "") return null;
	try {
		const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return "invalid";
		return parsed as Record<string, unknown>;
	} catch {
		return "invalid";
	}
}

/** Encode an ordering tuple as the opaque cursor token. */
export function encodeCursor(payload: Record<string, unknown>): string {
	return Buffer.from(JSON.stringify(payload)).toString("base64url");
}

/** The page size for a listing; null when a supplied limit is not a positive integer. */
export function readLimit(
	raw: string | undefined,
	fallback = LISTING_DEFAULT_LIMIT,
	max = LISTING_MAX_LIMIT,
): number | null {
	if (raw == null || raw === "") return fallback;
	const parsed = Number(raw);
	if (!Number.isInteger(parsed) || parsed < 1) return null;
	return Math.min(parsed, max);
}

/** A `(createdAt, id)` cursor for keysets ordered newest first. */
export function readTimeCursor(
	parsed: Record<string, unknown> | null,
): { at: Date; id: number } | null | "invalid" {
	if (parsed === null) return null;
	const at = typeof parsed.c === "string" ? new Date(parsed.c) : null;
	const id =
		typeof parsed.id === "number" && Number.isInteger(parsed.id) && parsed.id > 0
			? parsed.id
			: null;
	if (!at || Number.isNaN(at.getTime()) || id === null) return "invalid";
	return { at, id };
}

/** Encode a `(createdAt, id)` cursor. */
export function timeCursor(at: Date, id: number): string {
	return encodeCursor({ c: at.toISOString(), id });
}
