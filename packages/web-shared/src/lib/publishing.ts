// SPDX-License-Identifier: Apache-2.0
/**
 * Whether Anthers can write the signed-in account's records, so the site can warn them before
 * they try rather than when something is refused.
 *
 * An identity Anthers can write to is mandatory, so an account whose identity is held elsewhere
 * and whose permission is declined or lost cannot create the records that permission covers: a
 * creator cannot release a Work or publish a post or a project, and anybody cannot comment,
 * review, vote or follow. `publishRefusal` and `interactionPermissionRefusal` in the API are the
 * authority, and `GET /api/atproto/publishing` is what this reads. That request is also what rechecks a grant with the creator's own server, so
 * reading it is how a permission taken back somewhere else reaches the page.
 *
 * 🚨 **A prediction, never the decision**, on the same terms as `usePayoutsReady`: `null` means
 * the answer has not arrived, and a control stays enabled until it does. Callers test
 * `=== true`, never truthiness.
 */

import { useEffect, useRef, useState } from "react";
import { apiFetch } from "./rpc";

/** What `GET /api/atproto/publishing` answers. Mirrors `PublishingState` in the API. */
export interface PublishingState {
	/** The creator tier: Works, posts and projects. */
	route: "hosted" | "granted" | "ungranted" | "none";
	/** The tier every account has: comments, reviews, votes and follows. */
	interactions: "hosted" | "granted" | "ungranted" | "none";
	offered: boolean;
	did: string | null;
	handle: string;
	listed: number;
	/** Every `org.anthers.*` record type, with how many this identity currently holds. */
	records: {
		kind:
			| "work"
			| "post"
			| "project"
			| "comment"
			| "review"
			| "vote"
			| "follow"
			| "creditAcceptance";
		collection: string;
		count: number;
	}[];
	/**
	 * Whether the server holding an identity Anthers does not host is answering well enough that no
	 * notice is owed, or null when that was not asked. `reachable: false` only on a durable outage
	 * (and on Bluesky's servers one its status page reports); brief hiccups Anthers retries through
	 * stay `true`, and even a `false` blocks nothing on Anthers.
	 */
	server: {
		reachable: boolean;
		downSince: string | null;
		statusUrl: string | null;
		/** Whether that server answers `/account`, the reference PDS's own account page. */
		accountPage: boolean;
	} | null;
	/**
	 * Whether Anthers holds a credential for an identity it hosts, or null when it does not host
	 * this one. `"missing"` means nothing can be written to it at all until its holder sets the
	 * password; `"on_file"` only means a credential is there, not that the node still honors it.
	 */
	hostedCredential: "on_file" | "missing" | null;
}

/** How often a page left open asks again while everything answers, matching the API's recheck. */
export const PUBLISHING_RECHECK_MS = 15 * 60 * 1000;

/**
 * How often a page left open asks again while the identity server is reported down.
 *
 * ⚠️ **A down notice must clear itself.** Waiting the full fifteen minutes after a brief outage
 * makes the banner look stuck until refresh, long after the server is answering again; the API
 * lets a down answer stand for a minute, so a minute is how soon this can notice.
 */
export const PUBLISHING_DOWN_RECHECK_MS = 60 * 1000;

/** How long one answer is shared by every control that asks, before the next ask goes out. */
const SHARED_FOR_MS = 60 * 1000;

let shared: { at: number; answer: Promise<PublishingState | null> } | null = null;
let inFlight: Promise<PublishingState | null> | null = null;
const listeners = new Set<() => void>();

/**
 * Drop the shared answer and ask every mounted reader to ask again.
 *
 * ⭐ **A packaged shell's grant finishes without a page navigation**, so the banner and the
 * settings cards have nothing to notice it by. The mobile shell reloads the webview after the
 * exchange; the desktop does not, and reloading there would lose the injected session token.
 * This is the desktop's way of learning the fact changed, and the shared cache is dropped so the
 * next read cannot return the answer from before the grant.
 */
export function refreshPublishingState(): void {
	shared = null;
	inFlight = null;
	for (const listener of listeners) listener();
}

/**
 * One request's answer, shared by every caller within a minute of it.
 *
 * ⚠️ **Shared because a thread has a vote control per comment**, and each asking separately would
 * be a request per comment for one fact about the user.
 */
function readPublishingState(fresh = false): Promise<PublishingState | null> {
	const now = Date.now();
	if (!fresh && shared && now - shared.at < SHARED_FOR_MS) return shared.answer;
	if (inFlight) return inFlight;
	const request = apiFetch("/api/atproto/publishing")
		.then((res) => (res.ok ? (res.json() as Promise<PublishingState>) : null))
		.catch(() => null);
	inFlight = request;
	shared = { at: now, answer: request };
	void request.finally(() => {
		if (inFlight === request) inFlight = null;
	});
	return request;
}

/**
 * How long a page left open waits before asking again.
 *
 * ⚠️ **Faster while the identity server is reported down**, so a recovered server stops being
 * called down on its own rather than waiting out the quarter-hour grant recheck.
 */
export function publishingPollDelay(state: Pick<PublishingState, "server"> | null): number {
	return state?.server?.reachable === false ? PUBLISHING_DOWN_RECHECK_MS : PUBLISHING_RECHECK_MS;
}

/**
 * The publishing state, read on mount and, with `poll`, again after each poll delay.
 *
 * ⚠️ **Only the banner polls.** It is mounted on every signed-in page, so it is the one user
 * that sees a tab left open for an afternoon. A control reads once, which is enough to decide
 * whether it should be offered.
 */
export function usePublishingState(opts: { enabled?: boolean; poll?: boolean } = {}) {
	const { enabled = true, poll = false } = opts;
	const [state, setState] = useState<PublishingState | null>(null);
	const [revision, setRevision] = useState(0);
	const latest = useRef<PublishingState | null>(null);

	useEffect(() => {
		const listener = () => setRevision((value) => value + 1);
		listeners.add(listener);
		return () => {
			listeners.delete(listener);
		};
	}, []);

	useEffect(() => {
		if (!enabled) return;
		let live = true;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const schedule = () => {
			if (!poll) return;
			timer = setTimeout(() => {
				readPublishingState(true).then((next) => {
					if (!live) return;
					if (next) {
						latest.current = next;
						setState(next);
					}
					schedule();
				});
			}, publishingPollDelay(latest.current));
		};
		// A refresh means the cached answer predates the event that asked for the re-read.
		readPublishingState(revision > 0).then((next) => {
			if (!live) return;
			if (next) {
				latest.current = next;
				setState(next);
			}
			schedule();
		});
		return () => {
			live = false;
			if (timer) clearTimeout(timer);
		};
	}, [enabled, poll, revision]);

	return state;
}

/**
 * Whether publishing is blocked on the permission: true or false once known, null until then.
 *
 * ⚠️ **Only while Anthers is asking for it**, exactly as the API refuses. With asking closed
 * there is nothing a creator could press, so nothing is blocked and nothing is said.
 */
export function publishingPermissionMissing(state: PublishingState | null): boolean | null {
	if (!state) return null;
	return state.route === "ungranted" && state.offered;
}

/** The one-read form, for a page with a publish control. */
export function usePublishingPermissionMissing(): boolean | null {
	return publishingPermissionMissing(usePublishingState());
}

/**
 * Whether commenting, reviewing, voting and following are blocked on the permission: true or
 * false once known, null until then.
 *
 * ⚠️ **Not tied to whether Anthers is asking creators to publish**, exactly as the API refuses:
 * the user tier is asked for at every door, so it can always be given again.
 */
export function interactionPermissionMissing(state: PublishingState | null): boolean | null {
	if (!state) return null;
	return state.interactions === "ungranted";
}

/**
 * The one-read form, for a comment box, a review form, a vote or a follow.
 *
 * Off for a signed-out user, who has no permission to be missing and whose controls send them
 * to sign in instead.
 */
export function useInteractionPermissionMissing(signedIn: boolean): boolean | null {
	return interactionPermissionMissing(usePublishingState({ enabled: signedIn }));
}

/** What a disabled comment, review, vote or follow control says about why. */
export const INTERACTION_PERMISSION_HINT =
	"Give Anthers permission to write to your repository first — the banner at the top of the page has the button.";
