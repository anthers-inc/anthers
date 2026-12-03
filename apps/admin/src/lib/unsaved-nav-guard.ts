// SPDX-License-Identifier: Apache-2.0
/**
 * The in-app half of a screen's leave guard.
 *
 * `useBlocker` is React Router's supported answer for this, but it only works inside a
 * data router, and the admin app mounts a plain `BrowserRouter`; rewriting the router to
 * guard one screen is a larger change than the defect warrants. So the click is caught at
 * the document in the capture phase, before React Router's delegated handler at the app
 * root sees it: a link that would unmount the screen is canceled, and the caller is
 * handed the path it was heading for so it can ask.
 *
 * Only the path hrefs React Router itself renders are guarded, which keeps the hook out
 * of the browser's own location: an absolute or protocol-relative URL is a full document
 * navigation, and `beforeunload` already guards that. It also means the guard works under
 * whichever history the router is given, `BrowserRouter` in the app and a memory history
 * in tests.
 *
 * The guard owns no copy and no dialog. The page decides what "unsaved" means and renders
 * the prompt from `blockedTo`; `leave` only navigates once the operator has chosen to.
 *
 * Scope: link clicks only. Closing or reloading the tab stays `beforeunload`'s job, and
 * the browser's back and forward buttons are not clicks this screen can see.
 */
import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";

export interface UnsavedNavigationGuard {
	/** The path a blocked click was heading for, or null when nothing is waiting. */
	blockedTo: string | null;
	/** Let the blocked navigation proceed. The drafts it would unmount are discarded. */
	leave: () => void;
	/** Dismiss the prompt; the page and every draft on it stay exactly as they were. */
	stay: () => void;
}

/** A base that exists only to parse a path; no request or link ever uses it. */
const PARSE_BASE = "http://app.invalid";

/**
 * Guard in-app navigation while `unsaved` is true.
 *
 * A click counts as navigation when it left-clicks a router-rendered path link without a
 * modifier, opens in this window, and would land on a different path than the one the
 * router is on. In-route hash links therefore pass through untouched.
 */
export function useUnsavedNavigationGuard(unsaved: boolean): UnsavedNavigationGuard {
	const navigate = useNavigate();
	const location = useLocation();
	const [blockedTo, setBlockedTo] = useState<string | null>(null);
	// The listener is installed once; the ref keeps it reading this render's answers rather
	// than the ones from the render that attached it.
	const current = useRef({ unsaved, pathname: location.pathname, search: location.search });
	current.current = { unsaved, pathname: location.pathname, search: location.search };

	useEffect(() => {
		function onClick(event: MouseEvent) {
			const { unsaved, pathname, search } = current.current;
			if (!unsaved || event.defaultPrevented) return;
			if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
				return;
			}
			const target = event.target instanceof Element ? event.target.closest("a[href]") : null;
			if (!(target instanceof HTMLAnchorElement)) return;
			if (target.target !== "" && target.target !== "_self") return;
			if (target.hasAttribute("download")) return;

			const href = target.getAttribute("href") ?? "";
			if (!href.startsWith("/") || href.startsWith("//")) return;
			const url = new URL(href, PARSE_BASE);
			// A link to the route already on screen re-renders in place; nothing unmounts, so
			// there is nothing to lose and no reason to interrupt.
			if (url.pathname === pathname && url.search === search) return;

			event.preventDefault();
			// React Router delegates clicks at the app root, below this document listener;
			// stopping the event here is what keeps its handler from navigating first.
			event.stopPropagation();
			setBlockedTo(`${url.pathname}${url.search}${url.hash}`);
		}
		document.addEventListener("click", onClick, true);
		return () => document.removeEventListener("click", onClick, true);
	}, []);

	// A save that lands while the prompt is open leaves nothing to discard, so the prompt
	// closes rather than asking about work that is no longer there.
	useEffect(() => {
		if (!unsaved) setBlockedTo(null);
	}, [unsaved]);

	function leave() {
		const to = blockedTo;
		setBlockedTo(null);
		if (to !== null) navigate(to);
	}

	function stay() {
		setBlockedTo(null);
	}

	return { blockedTo, leave, stay };
}
