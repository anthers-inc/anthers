// SPDX-License-Identifier: Apache-2.0
/**
 * A request-scoped cache for user facts that cannot change between reads in one request.
 *
 * The listing and detail routes resolve the same viewer, preferences, parental policy and
 * Work owner set more than once — once for the access context, again for the serializer,
 * again for a gate — and each call was its own database read. This module gives the whole
 * request one memoized promise per key so every caller shares the result. It is scoped with
 * `AsyncLocalStorage` from a middleware in `index.ts`, so service helpers called with only a
 * `userId` participate without threading the Hono context through every signature.
 *
 * A caller outside a request (a service test, a background job) gets a plain read. Writers
 * that change a cached fact in a request call `forgetRequestReads` for its prefix before a
 * later read can see the old value.
 */
import { AsyncLocalStorage } from "node:async_hooks";

interface RequestScope {
	reads: Map<string, Promise<unknown>>;
}

const storage = new AsyncLocalStorage<RequestScope>();

/** Run `work` with its own fresh read cache. Called once per request by the API middleware. */
export function runInRequestScope<T>(work: () => T): T {
	return storage.run({ reads: new Map() }, work);
}

/**
 * Return the promise already recorded for `key`, or start and record `load`. A rejected
 * load is removed so a later read in the same request can retry rather than inherit the
 * failure.
 */
export function memoizeRequestRead<T>(key: string, load: () => Promise<T>): Promise<T> {
	const store = storage.getStore();
	if (!store) return load();
	const held = store.reads.get(key);
	if (held) return held as Promise<T>;
	const pending = load();
	store.reads.set(key, pending);
	void pending.catch(() => {
		if (store.reads.get(key) === pending) store.reads.delete(key);
	});
	return pending;
}

/** Drop every memoized read whose key starts with `prefix`. Called after a write in-request. */
export function forgetRequestReads(prefix: string): void {
	const store = storage.getStore();
	if (!store) return;
	for (const key of store.reads.keys()) {
		if (key.startsWith(prefix)) store.reads.delete(key);
	}
}
