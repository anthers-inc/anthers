// SPDX-License-Identifier: Apache-2.0
/**
 * Load one admin endpoint into a screen: what the screen may claim about the read, the data
 * it has, and a way to ask again after an action or a failure.
 *
 * 🚨 **A failed read and an empty answer are different facts, and this module is what makes
 * them impossible to confuse.** A queue that prints "No issue report is open" under a load
 * error, or three zeroed cards under one, tells the operator the queue is clear when nobody
 * has managed to look — the failure the state contract below exists to prevent. The rule: a
 * screen may render an empty state, or any figure, **only after a successful read**, and only
 * the last good answer may be shown while a later read fails, labeled stale and timestamped.
 *
 * The states are a discriminated union rather than flags, so a screen cannot be loading and
 * failed at once, and `data` does not exist at all in the two states that have no answer.
 * `stale` carries both the last good answer and the failure that made it stale, which is why
 * its as-of time and its Retry are always available together.
 *
 * ⚠️ **A retry keeps the stale label until it succeeds.** Clearing the failure when the
 * attempt starts would relabel the old rows as current at the moment the operator asks for
 * better ones, and would re-enable the actions the stale state had closed.
 *
 * `components/read-state.tsx` carries the two banners a screen shows for the `failed` and
 * `stale` states, so the words and the Retry stay identical everywhere the contract is
 * adopted; a screen supplies what it was reading and branches on `state.kind` for the rest.
 *
 * ⭐ **Only the newest attempt settles state.** Every load takes a generation token, and an
 * answer whose token is no longer current is dropped, so a slow read for a previous filter —
 * or for a component that has unmounted — can never overwrite the state a newer question put
 * there. This is the same ordering rule `@anthers/web-shared/request-state` states for the
 * web app's Settings panels; the admin contract adds the as-of stamp and the failure that
 * outlives its retry, which that snapshot deliberately does not carry.
 *
 * A 401 re-reads the session rather than showing an error, because it means the session ended
 * — a deactivation, an address change or the 12-hour limit — and the right screen then is the
 * sign-in.
 */
import { apiFetch } from "@anthers/web-shared/rpc";
import { useCallback, useEffect, useRef, useState } from "react";
import { useSession } from "./session";

/**
 * Exactly one of the states a screen may be in, and the claims each one licenses.
 *
 * - `loading` — nothing has answered yet. Show a loading state and claim nothing: not empty,
 *   not healthy. A refresh in flight over an existing answer is not this state; it is
 *   `ready` or `stale` with the hook's `loading` flag set, because the answer is still there.
 * - `failed` — the read failed and no answer exists. Show the failure with a Retry, and no
 *   empty state or figure.
 * - `ready` — the read succeeded. `data` may be empty or full: a successful answer with no
 *   rows is the only empty state there is, and only the screen knows which field holds the
 *   rows. Only this state, and `stale` below, licenses an empty claim or a number.
 * - `stale` — a later read failed, and `data` is the last good answer it never replaced.
 *   Say so with `asOf`, offer Retry, and withhold any action that would act on a row which
 *   may have changed since.
 */
export type AdminReadState<T> =
	| { kind: "loading" }
	| { kind: "failed"; error: string }
	| { kind: "ready"; data: T; asOf: Date }
	| { kind: "stale"; data: T; asOf: Date; error: string };

/** What a component reads from `useAdminData`. */
export interface AdminRead<T> {
	/** The one value a screen branches on to decide what it may claim. */
	state: AdminReadState<T>;
	/** The last good answer, or null before one arrives — kept for callers predating `state`. */
	data: T | null;
	/** True while a read is in flight. */
	loading: boolean;
	/** The most recent failure, or null when the most recent read succeeded. */
	error: string | null;
	/** Ask again, keeping the last good answer on screen. */
	reload: () => void;
}

/** One successful answer, carrying the instant it arrived. */
interface Answer<T> {
	value: T;
	at: Date;
}

/** One read's settled and in-flight facts, tagged with the question it answers. */
interface ReadSnapshot<T> {
	/** The request this snapshot answers — the path, since that is what a screen asks. */
	path: string;
	/** The last successful answer for `path`, retained across a retry of the same question. */
	answer: Answer<T> | null;
	/** The most recent failure, cleared only by a successful read of the same path. */
	error: string | null;
	/** True while a read for `path` is in flight. */
	loading: boolean;
}

/**
 * Start a read.
 *
 * The same question asked again keeps the last good answer **and** the failure that made it
 * stale, because nothing has answered the new attempt yet. A different path is a different
 * question: its answer says nothing about this one, so everything resets.
 */
function beginRead<T>(snapshot: ReadSnapshot<T>, path: string): ReadSnapshot<T> {
	if (snapshot.path !== path) {
		return { path, answer: null, error: null, loading: true };
	}
	return { ...snapshot, loading: true };
}

/** A read answered. An answer for a question the screen has moved past is dropped. */
function readSucceeded<T>(
	snapshot: ReadSnapshot<T>,
	path: string,
	answer: Answer<T>,
): ReadSnapshot<T> {
	if (snapshot.path !== path) return snapshot;
	return { path, answer, error: null, loading: false };
}

/** A read failed. A failure for a question the screen has moved past is dropped too. */
function readFailed<T>(snapshot: ReadSnapshot<T>, path: string, error: string): ReadSnapshot<T> {
	if (snapshot.path !== path) return snapshot;
	return { ...snapshot, error, loading: false };
}

/** The state `snapshot` describes for `path`, with a path change reading as a fresh load. */
function readState<T>(snapshot: ReadSnapshot<T>, path: string): AdminReadState<T> {
	if (snapshot.path !== path) return { kind: "loading" };
	if (snapshot.answer) {
		return snapshot.error === null
			? { kind: "ready", data: snapshot.answer.value, asOf: snapshot.answer.at }
			: {
					kind: "stale",
					data: snapshot.answer.value,
					asOf: snapshot.answer.at,
					error: snapshot.error,
				};
	}
	if (snapshot.error !== null) return { kind: "failed", error: snapshot.error };
	return { kind: "loading" };
}

/**
 * Read one admin endpoint, and report what the screen may claim about it.
 *
 * `path` is the request identity as well as the address: change it (a filter, a selected
 * record) and the read starts fresh, because the previous answer describes a question the
 * screen is no longer asking. `reload` re-asks the current one and keeps its last answer.
 */
export function useAdminData<T>(path: string): AdminRead<T> {
	const { refresh } = useSession();
	const [snapshot, setSnapshot] = useState<ReadSnapshot<T>>(() => ({
		path,
		answer: null,
		error: null,
		loading: true,
	}));
	const generation = useRef(0);

	const load = useCallback(async (): Promise<Answer<T>> => {
		let res: Response;
		try {
			res = await apiFetch(path);
		} catch {
			throw new Error("Couldn't reach the API.");
		}
		if (res.status === 401) {
			// The session ended; the shell replaces this screen with the sign-in once the
			// re-read lands. Rejecting means this screen claims no answer in the meantime.
			await refresh();
			throw new Error("Your admin session ended. Sign in again to read this.");
		}
		if (!res.ok) throw new Error(await errorText(res));
		let value: T;
		try {
			value = (await res.json()) as T;
		} catch {
			throw new Error("The API answered with something this screen could not read.");
		}
		return { value, at: new Date() };
	}, [path, refresh]);

	const run = useCallback(() => {
		const token = ++generation.current;
		setSnapshot((current) => beginRead(current, path));
		load().then(
			(answer) => {
				if (token === generation.current) {
					setSnapshot((current) => readSucceeded(current, path, answer));
				}
			},
			(error: unknown) => {
				if (token === generation.current) {
					setSnapshot((current) => readFailed(current, path, failureText(error)));
				}
			},
		);
	}, [path, load]);

	useEffect(() => {
		run();
		return () => {
			// Abandon anything in flight: an answer for a screen that no longer asks — or a
			// component that has unmounted — may not settle state.
			generation.current += 1;
		};
	}, [run]);

	// A path that changed this frame has not had its read begin yet; report the state that
	// read will start from rather than one frame of the previous question's answer.
	const current = snapshot.path === path ? snapshot : null;
	return {
		state: readState(snapshot, path),
		data: current?.answer?.value ?? null,
		loading: current?.loading ?? true,
		error: current?.error ?? null,
		reload: run,
	};
}

/** A rejection, in the words the screen can show. */
function failureText(error: unknown): string {
	if (error instanceof Error && error.message.trim()) return error.message;
	return "Couldn't reach the API.";
}

/**
 * Send a JSON body to an admin endpoint, answering with the parsed body or the error to show.
 *
 * The status travels beside the error because some refusals are a different state rather than a
 * message: a send refused because its recipient count moved has to clear the review and re-read
 * the group, where a network failure leaves the review intact so the operator can retry it.
 */
async function adminSend<T>(
	method: "POST" | "PUT",
	path: string,
	body?: unknown,
): Promise<{ ok: true; data: T } | { ok: false; error: string; status: number | null }> {
	try {
		const res = await apiFetch(path, {
			method,
			headers: body === undefined ? undefined : { "Content-Type": "application/json" },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		if (!res.ok) return { ok: false, error: await errorText(res), status: res.status };
		return { ok: true, data: (await res.json()) as T };
	} catch {
		return { ok: false, error: "Couldn't reach the API.", status: null };
	}
}

/** POST a JSON body to an admin endpoint. */
export function adminPost<T = unknown>(path: string, body?: unknown) {
	return adminSend<T>("POST", path, body);
}

/** PUT a JSON body to an admin endpoint. */
export function adminPut<T = unknown>(path: string, body?: unknown) {
	return adminSend<T>("PUT", path, body);
}

/** DELETE an admin endpoint, which answers 204 with no body to parse. */
export async function adminDelete(
	path: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
	try {
		const res = await apiFetch(path, { method: "DELETE" });
		if (!res.ok) return { ok: false, error: await errorText(res) };
		return { ok: true };
	} catch {
		return { ok: false, error: "Couldn't reach the API." };
	}
}

async function errorText(res: Response): Promise<string> {
	const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
	return typeof body?.error === "string" ? body.error : `The request failed (${res.status}).`;
}
