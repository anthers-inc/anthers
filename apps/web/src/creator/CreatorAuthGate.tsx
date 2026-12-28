// SPDX-License-Identifier: Apache-2.0
import { useAuth } from "@anthers/web-shared/auth";
import { isNative } from "@anthers/web-shared/rpc";
import LoadingSpinner from "@anthers/web-shared/ui/LoadingSpinner";
import type { ReactNode } from "react";
import { Navigate } from "react-router-dom";
import AppSignIn from "../components/auth/AppSignIn";

/**
 * The creator side is the creator management surface, so its pages require a signed-in
 * *creator*. It shares the consumer session (the `.anthers.org`-scoped cookie; see
 * epic E50) but has no login of its own, and creator mode is enabled on the consumer
 * site. So:
 *   - not signed in            → consumer /login
 *   - signed in, not a creator → consumer /settings (where creator mode is enabled)
 *   - signed-in creator        → render
 * While auth resolves, show a spinner rather than flashing the page.
 *
 * Any packaged shell — desktop or phone — cannot navigate away: sending the window to
 * anthers.org would abandon the bundled SPA for a page the app can't come back from.
 * There, an unauthenticated creator gets the in-app browser handoff instead, and a
 * non-creator gets a link that opens the consumer settings in their real browser.
 */
export default function CreatorAuthGate({ children }: { children: ReactNode }) {
	const { user, isAuthenticated, isLoading } = useAuth();
	const creatorMode = Boolean(user?.creatorMode);
	// Any packaged shell carries a bearer token instead of a cookie, so the sign-in
	// surface is the shell's own on every platform — desktop and phone alike.
	const native = isNative();

	// In a browser these are ordinary in-app routes now — the creator side is a section of this
	// app, not a separate origin, so what used to be a cross-origin `window.location.href`
	// is a client-side redirect that keeps the session, the history entry and the bundle.
	if (!native && !isLoading && !isAuthenticated) return <Navigate to="/login" replace />;
	// ⚠️ **`?creator=1`, because the bare redirect was a silent one.** The destination is
	// right — creator mode is enabled on that page — but somebody who clicked into the creator side
	// arrived at account settings with nothing saying why they were moved or which of the
	// switches there was the one they wanted. The flag is what `SettingsPage` reads to say so.
	if (!native && !isLoading && !creatorMode) return <Navigate to="/settings?creator=1" replace />;

	if (native && !isLoading && !isAuthenticated) {
		return <AppSignIn />;
	}

	if (native && !isLoading && !creatorMode) {
		return (
			<div className="min-h-dvh flex items-center justify-center px-4">
				<div className="card bg-base-200 w-full max-w-md">
					<div className="card-body">
						<h1 className="card-title text-xl">Creator mode isn't on yet</h1>
						<p className="text-sm text-base-content/60">
							The Creator side is for creators. Turn on creator mode in your account settings, then
							reopen this app.
						</p>
						<div className="card-actions mt-4">
							<a
								href="https://anthers.org/settings"
								target="_blank"
								rel="noreferrer"
								className="btn btn-primary btn-sm"
							>
								Open account settings
							</a>
						</div>
					</div>
				</div>
			</div>
		);
	}

	if (isLoading || !isAuthenticated || !creatorMode) {
		return (
			<div className="flex justify-center items-center min-h-[60vh]">
				<LoadingSpinner size="lg" />
			</div>
		);
	}

	return <>{children}</>;
}
