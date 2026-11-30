// SPDX-License-Identifier: Apache-2.0
/**
 * One read, one state: what a Settings panel shows while its request is in flight, after
 * it fails, and after it succeeds with nothing to show.
 *
 * 🚨 **A failed read and an empty answer are different facts, and the panels that render
 * both as "nothing here" are the reason this module exists** (Parker, 2026-11-30). A card
 * that says "no card saved" because the read failed tells the user their card is gone; a
 * dashboard that prints zero totals beside an error tells them their time bought nothing.
 * The rule the snapshot enforces: **a panel may show an empty state only after a successful
 * response with no rows in it**, and until then it owes the user either a loading state or
 * the failure with a way to retry.
 *
 * ⭐ **A retry keeps the last good answer; a different request does not.** Re-asking the
 * same question leaves the previous answer on screen while the new one is in flight, so a
 * refresh does not blank a card the user is reading. Asking about a different month, day or
 * tab clears it, because the previous answer describes a period the heading no longer names.
 * That distinction is the whole reason the key is separate from the attempt.
 *
 * The snapshot functions are pure so the retention and settling rules can be tested without
 * a browser; the hook is a thin wrapper that adds the ordering guard (only the latest
 * attempt may settle) and the React state.
 */
import { useCallback, useEffect, useRef, useState } from "react";

/** What one resource's read currently knows, tagged with the request it answers. */
export interface ResourceSnapshot<T> {
	/** The request this snapshot describes — the period, tab or pagination scope. */
	key: string;
	/** The last successful answer for `key`, retained across a retry of the same key. */
	data: T | null;
	/** The failure from the most recent attempt, or null when that attempt succeeded. */
	error: string | null;
	/** True while an attempt is in flight. */
	loading: boolean;
	/** True once an attempt for `key` has settled, successfully or not. */
	settled: boolean;
}

/** The state before any attempt has settled: loading, with nothing known. */
export function initialSnapshot<T>(key: string): ResourceSnapshot<T> {
	return { key, data: null, error: null, loading: true, settled: false };
}

/**
 * A new attempt for `key`.
 *
 * Same key: the last good answer stays, and the new attempt clears the previous failure so a
 * retry does not show its own error underneath a spinner. New key: everything resets, because
 * the old answer belongs to a request the panel is no longer asking about.
 */
export function beginAttempt<T>(snapshot: ResourceSnapshot<T>, key: string): ResourceSnapshot<T> {
	if (snapshot.key !== key) return initialSnapshot<T>(key);
	return { ...snapshot, error: null, loading: true };
}

/** The attempt succeeded. A result for a key the panel has moved past is ignored. */
export function settleReady<T>(
	snapshot: ResourceSnapshot<T>,
	key: string,
	data: T,
): ResourceSnapshot<T> {
	if (snapshot.key !== key) return snapshot;
	return { key, data, error: null, loading: false, settled: true };
}

/**
 * The attempt failed.
 *
 * A failure for a key the panel has moved past is ignored rather than allowed to overwrite
 * the newer request's state; that guard lives here as well as in the hook because a late
 * response is exactly the bug the key exists to make impossible.
 */
export function settleFailed<T>(
	snapshot: ResourceSnapshot<T>,
	key: string,
	error: string,
): ResourceSnapshot<T> {
	if (snapshot.key !== key) return snapshot;
	return { ...snapshot, error, loading: false, settled: true };
}

/** The message a failure shows: the loader's own, or the caller's fallback. */
export function failureMessage(error: unknown, fallback: string): string {
	if (error instanceof Error && error.message.trim()) return error.message;
	return fallback;
}

/** What a component reads from `useResource`. */
export interface Resource<T> {
	/** The last successful answer for the current key, or null before one arrives. */
	data: T | null;
	/** The current failure, or null when the most recent attempt succeeded. */
	error: string | null;
	/** True while an attempt is in flight. */
	loading: boolean;
	/** True while the first answer for the current key is still on its way. */
	firstLoad: boolean;
	/** True once an attempt for the current key has settled. */
	settled: boolean;
	/** Re-ask the same question, keeping the last good answer on screen. */
	reload: () => void;
	/** Replace the local answer after a successful write, without re-reading. */
	setData: (next: T | null | ((current: T | null) => T | null)) => void;
}

/**
 * Read one resource, keyed by the request it answers.
 *
 * `key` is the request identity: compose the period, the tab or the day into it, and a change
 * starts a fresh read under the new key. `load` may be an inline function; only the newest
 * attempt's result is applied, so an out-of-order response cannot replace a newer one.
 * `fallbackMessage` is part of the effect's identity, so pass a literal rather than a string
 * built during render.
 */
export function useResource<T>(
	key: string,
	load: () => Promise<T>,
	fallbackMessage: string,
): Resource<T> {
	const [snapshot, setSnapshot] = useState<ResourceSnapshot<T>>(() => initialSnapshot<T>(key));
	const generation = useRef(0);
	const loadRef = useRef(load);
	loadRef.current = load;

	/**
	 * Start one attempt. `generation` is the ordering guard: a response settles only if no
	 * newer attempt has begun since, and the effect's cleanup bumps it so an attempt in flight
	 * is abandoned when the key changes or the panel unmounts.
	 */
	const run = useCallback(() => {
		const token = ++generation.current;
		setSnapshot((current) => beginAttempt(current, key));
		loadRef.current().then(
			(data) => {
				if (token === generation.current) {
					setSnapshot((current) => settleReady(current, key, data));
				}
			},
			(error: unknown) => {
				if (token === generation.current) {
					setSnapshot((current) =>
						settleFailed(current, key, failureMessage(error, fallbackMessage)),
					);
				}
			},
		);
	}, [key, fallbackMessage]);

	useEffect(() => {
		run();
		return () => {
			generation.current += 1;
		};
	}, [run]);

	const reload = run;
	const setData = useCallback((next: T | null | ((current: T | null) => T | null)) => {
		setSnapshot((current) => ({
			...current,
			data:
				typeof next === "function" ? (next as (value: T | null) => T | null)(current.data) : next,
		}));
	}, []);

	// A key that changed this frame has not had its attempt begin yet; report the state the
	// pending attempt will start from rather than one frame of the previous request's data.
	const current = snapshot.key === key ? snapshot : initialSnapshot<T>(key);
	return {
		data: current.data,
		error: current.error,
		loading: current.loading,
		firstLoad: current.loading && current.data === null,
		settled: current.settled,
		reload,
		setData,
	};
}

/**
 * A failed read, in the words the user will read, with the way to ask again.
 *
 * The Retry button is not decoration: a failure with no way forward is the dead end this
 * module replaces, and a panel that offers one without the other has not fixed anything.
 */
export function RequestFailure({
	message,
	onRetry,
	className = "mt-2",
}: {
	message: string;
	onRetry: () => void;
	className?: string;
}) {
	return (
		<div role="alert" className={`alert alert-error text-sm ${className}`}>
			<span>{message}</span>
			<button type="button" className="btn btn-ghost btn-xs" onClick={onRetry}>
				Retry
			</button>
		</div>
	);
}
