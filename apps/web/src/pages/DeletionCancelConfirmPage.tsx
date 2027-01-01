// SPDX-License-Identifier: Apache-2.0
/**
 * The warning between an OAuth callback and an account that has a deletion scheduled
 * (route: `/auth/cancel-deletion`).
 *
 * Reached only by redirect from `GET /api/atproto/callback` after the person has proved
 * ownership of the identity at its own server and that identity's `users` row carries a
 * non-null `deletionRequestedAt`. By the time this page renders, NO session exists yet:
 * the browser holds only the short-lived HttpOnly `deletion_confirm` cookie the callback
 * set. Nothing on this page can pass a `userId` — the confirm and decline POSTs read
 * that cookie and re-check the live row server-side.
 *
 * The two answers are deliberately symmetric in clarity and opposite in outcome:
 *
 *   • *Sign In and Cancel Deletion* spends the token on the server, cancels the scheduled
 *     deletion, and signs the account in here (and hands a packaged shell its code when
 *     the round trip started there).
 *   • *Keep Deletion Scheduled* spends the token so it can never be used afterward,
 *     leaves the deletion scheduled, creates no session, and returns to `/login`.
 */

import { sanitizeNextPath } from "@anthers/shared/next-path";
import { useAuth } from "@anthers/web-shared/auth";
import { usePageTitle } from "@anthers/web-shared/page-title";
import { apiFetch } from "@anthers/web-shared/rpc";
import LoadingSpinner from "@anthers/web-shared/ui/LoadingSpinner";
import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { mergeIntoServerCart } from "../lib/cart";

type PendingState =
	| { status: "loading" }
	| { status: "ready"; handle: string; scheduledFor: string }
	| { status: "unavailable" };

export default function DeletionCancelConfirmPage() {
	usePageTitle("Account Deletion Scheduled");
	const navigate = useNavigate();
	const { refreshUser } = useAuth();
	const [state, setState] = useState<PendingState>({ status: "loading" });
	const [busy, setBusy] = useState<"confirm" | "decline" | null>(null);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		let live = true;
		apiFetch("/api/auth/deletion-confirmation")
			.then((res) => res.json())
			.then((body: { pending: boolean; handle?: string | null; scheduledFor?: string | null }) => {
				if (!live) return;
				if (body.pending && body.handle && body.scheduledFor) {
					setState({
						status: "ready",
						handle: body.handle,
						scheduledFor: body.scheduledFor,
					});
				} else {
					setState({ status: "unavailable" });
				}
			})
			.catch(() => {
				if (live) setState({ status: "unavailable" });
			});
		return () => {
			live = false;
		};
	}, []);

	const confirm = useCallback(async () => {
		setBusy("confirm");
		setError(null);
		try {
			const res = await apiFetch("/api/auth/deletion-confirmation/confirm", { method: "POST" });
			const body = (await res.json().catch(() => ({}))) as {
				canceled?: boolean;
				next?: string | null;
				code?: string | null;
				error?: string;
				reason?: string;
			};
			if (!res.ok || !body.canceled) {
				setError(body.error ?? "We couldn't cancel the deletion. Please try again.");
				if (body.reason === "invalid_confirmation" || body.reason === "deletion_not_pending") {
					setState({ status: "unavailable" });
				}
				setBusy(null);
				return;
			}
			// Same landing order as an ordinary OAuth login: merge the scratch cart first,
			// then refresh the auth context (which unmounts this page), then navigate.
			await mergeIntoServerCart().catch(() => {});
			await refreshUser();
			if (body.code) {
				navigate(`/auth/callback?code=${encodeURIComponent(body.code)}`, { replace: true });
				return;
			}
			navigate(sanitizeNextPath(body.next) ?? "/library", { replace: true });
		} catch {
			setError("We couldn't reach Anthers. Nothing was canceled by this attempt.");
			setBusy(null);
		}
	}, [navigate, refreshUser]);

	const decline = useCallback(async () => {
		setBusy("decline");
		setError(null);
		try {
			await apiFetch("/api/auth/deletion-confirmation/decline", { method: "POST" });
		} finally {
			navigate("/login?deletion=declined", { replace: true });
		}
	}, [navigate]);

	const futureDate =
		state.status === "ready" && new Date(state.scheduledFor).getTime() > Date.now()
			? new Date(state.scheduledFor).toLocaleDateString(undefined, { dateStyle: "long" })
			: null;

	return (
		<div className="flex flex-1 items-center justify-center px-4 py-10">
			<div className="card w-full max-w-md bg-base-200 shadow-lg">
				<div className="card-body gap-3">
					<h1 className="card-title justify-center text-2xl">Account Deletion Scheduled</h1>

					{state.status === "loading" ? (
						<div className="flex flex-col items-center gap-3 py-6">
							<LoadingSpinner size="lg" />
							<p className="text-sm text-base-content/60">Checking your account…</p>
						</div>
					) : state.status === "unavailable" ? (
						<>
							{error && (
								<div className="alert alert-error text-sm">
									<span>{error}</span>
								</div>
							)}
							<p className="text-sm leading-relaxed text-base-content/75">
								This sign-in confirmation is no longer open. If you still want to review a scheduled
								deletion, sign in again at your identity server to receive a fresh one.
							</p>
							<Link to="/login" className="btn btn-primary mt-2 w-full">
								Back to Log In
							</Link>
						</>
					) : (
						<>
							<p className="text-center text-sm font-medium text-base-content/85">
								@{state.handle}
							</p>
							<div className="alert alert-warning text-sm">
								<span>
									Deletion is scheduled for this account
									{futureDate ? ` (${futureDate})` : ""}, and signing in cancels it.
								</span>
							</div>
							<p className="text-sm leading-relaxed text-base-content/75">
								Confirming cancels the deletion for the whole account and signs you in. Keeping the
								deletion scheduled leaves it to go ahead on schedule and does not sign you in.
							</p>
							{error && <p className="text-sm text-error">{error}</p>}
							<button
								type="button"
								className="btn btn-primary mt-2 w-full"
								disabled={busy !== null}
								onClick={() => void confirm()}
							>
								{busy === "confirm" ? (
									<span className="loading loading-spinner loading-sm" />
								) : (
									"Sign In and Cancel Deletion"
								)}
							</button>
							<button
								type="button"
								className="btn btn-outline w-full"
								disabled={busy !== null}
								onClick={() => void decline()}
							>
								{busy === "decline" ? (
									<span className="loading loading-spinner loading-sm" />
								) : (
									"Keep Deletion Scheduled"
								)}
							</button>
							<div className="text-center text-xs text-base-content/60">
								<Link to="/login" className="link">
									Back to Log In
								</Link>
							</div>
						</>
					)}
				</div>
			</div>
		</div>
	);
}
