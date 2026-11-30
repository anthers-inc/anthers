// SPDX-License-Identifier: Apache-2.0
/**
 * Desktop sign-in confirmation — the browser half of the desktop Studio's enrollment.
 *
 * The desktop app never asks for a password. It opens this page in the SYSTEM browser,
 * where the creator usually already holds a normal cookie session, and one confirm
 * click mints a separate, independently revocable desktop token. The token itself is
 * never shown here or put in the URL: the page hands back a one-time `code`, which the
 * app redeems with the PKCE verifier only it holds. See `apps/api/src/middleware/bearer.ts`.
 *
 * ⚠️ **`?redirect=mobile` is which app is listening, not where to go.** The desktop answers
 * on its own `anthers://` scheme, and a phone cannot: any app on Android may claim a custom
 * scheme, so the mobile shell registers verified `https://anthers.org` links instead and the
 * code comes back through one. The value is an enum rather than a URL on purpose — a
 * caller-supplied address here would be an open redirect on a page that just minted a
 * credential.
 *
 * ⭐ **This page is deliberately kept, not a leftover interstitial.** It is the browser-side
 * branch point: a browser already holding an Anthers session mints the app's code directly
 * and never visits an identity server; one without starts the OAuth at the handle's server.
 * It is also the only surface that can explain a refused handle or an unreachable identity
 * server, because by then the app is behind the browser. A redirect endpoint that skipped the
 * page would have to reproduce both jobs, so it would move the happy path to the API and
 * leave the page as the error path rather than remove it.
 *
 * ⭐ **The same page is the browser half of a publishing grant.** A packaged shell opens it
 * with `purpose=publish`; the enrollment was bound to the app's account at start under the
 * app's bearer, so the page starts the grant for that account and the browser supplies only
 * the identity server's consent. The callback mints the app's one-time code. Sign-in and the
 * grant share the enrollment and the code, and differ only in what the browser asks the API
 * for.
 */
import { useAuth } from "@anthers/web-shared/auth";
import { apiFetch } from "@anthers/web-shared/rpc";
import LoadingSpinner from "@anthers/web-shared/ui/LoadingSpinner";
import { useCallback, useEffect, useRef, useState } from "react";
import { Navigate, useLocation, useSearchParams } from "react-router-dom";

type Phase = "loading" | "expired" | "ready" | "authorizing" | "done" | "error";

export default function DesktopAuthorizePage() {
	const { isAuthenticated, isLoading, signInWithIdentity } = useAuth();
	const location = useLocation();
	const [params] = useSearchParams();
	const challenge = params.get("challenge") ?? "";
	const mobile = params.get("redirect") === "mobile";
	/**
	 * What the app opened this page for.
	 *
	 * `login` is the sign-in handoff this page was built for. `publish` is the same handoff
	 * asking the browser to be the place the publishing grant is authorized: the app is already
	 * signed in, and what it needs is the identity server's consent plus a code to redeem. The
	 * enrollment carries the answer, so a query string can only choose the first paint, never
	 * who the grant is for.
	 */
	const [purpose, setPurpose] = useState<"login" | "publish">(
		params.get("purpose") === "publish" ? "publish" : "login",
	);
	/**
	 * The handle, when the app asked for this sign-in from a field of its own.
	 *
	 * 🚨 **A phone browser usually has no Anthers session**, so this page used to be a dead
	 * end for the app: it bounced to `/login`, the person signed in there, and came back to
	 * a page whose challenge the login round trip had lost. The app now asks for the handle
	 * first and passes it here, so the first thing this page does is hand the person to the
	 * server that holds their identity, exactly as `/login` does, and come back with the
	 * challenge intact.
	 */
	const handle = params.get("handle") ?? "";

	const [phase, setPhase] = useState<Phase>("loading");
	const [label, setLabel] = useState<string | null>(null);
	/**
	 * The handle of the account the enrollment is for, from the server.
	 *
	 * A publishing grant is bound to an account at start, so the page names that account rather
	 * than one a query string supplied; the query handle is only the sign-in door's own field.
	 */
	const [accountHandle, setAccountHandle] = useState(handle);
	const [error, setError] = useState<string | null>(null);
	// One start and one auto-confirm per visit: React StrictMode runs effects twice in
	// development, and a second OAuth start would spend a second pending challenge.
	const signInStarted = useRef(false);
	const confirmed = useRef(false);
	const publishStarted = useRef(false);

	useEffect(() => {
		if (!challenge) {
			setPhase("expired");
			return;
		}
		let canceled = false;
		apiFetch(`/api/auth/desktop/pending/${encodeURIComponent(challenge)}`)
			.then(async (res) => {
				if (canceled) return;
				if (!res.ok) {
					setPhase("expired");
					return;
				}
				const data = (await res.json()) as {
					label: string | null;
					purpose: "login" | "publish";
					handle: string | null;
				};
				setLabel(data.label);
				setPurpose(data.purpose);
				if (data.handle) setAccountHandle(data.handle);
				setPhase("ready");
			})
			.catch(() => {
				if (!canceled) setPhase("expired");
			});
		return () => {
			canceled = true;
		};
	}, [challenge]);

	const confirm = useCallback(async () => {
		setPhase("authorizing");
		setError(null);
		try {
			const res = await apiFetch("/api/auth/desktop/authorize", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ challenge }),
			});
			if (!res.ok) {
				const data = (await res.json().catch(() => null)) as { error?: string } | null;
				throw new Error(data?.error ?? "Could not complete sign-in.");
			}
			const { code } = (await res.json()) as { code: string };
			setPhase("done");
			// Hand the code back to whichever app asked. Only the code travels here — it is
			// useless without the verifier the app kept to itself.
			const callback = mobile
				? `https://anthers.org/auth/callback?code=${encodeURIComponent(code)}`
				: `anthers://auth/callback?code=${encodeURIComponent(code)}`;
			window.location.href = callback;
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not complete sign-in.");
			setPhase("error");
		}
	}, [challenge, mobile]);

	/**
	 * Start the publishing grant from the browser, where the state cookie can live.
	 *
	 * ⭐ **The enrollment was bound to the app's account under the app's own bearer**, so
	 * nothing here supplies a handle: the API authorizes against the DID on the enrollment, not
	 * the browser's session, and the app's challenge is what lets it redeem the answer. The
	 * redirect that follows is the identity server's consent.
	 */
	const startPublishGrant = useCallback(async () => {
		setPhase("authorizing");
		setError(null);
		try {
			const res = await apiFetch("/api/atproto/auth", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ intent: "publish", deviceChallenge: challenge }),
			});
			if (!res.ok) {
				const data = (await res.json().catch(() => null)) as { error?: string } | null;
				throw new Error(data?.error ?? "Could not start the permission request.");
			}
			const { authorization_url } = (await res.json()) as { authorization_url: string };
			window.location.href = authorization_url;
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not start the permission request.");
			setPhase("error");
		}
	}, [challenge]);

	/** Clear the failed attempt so the publish effect starts it again from the top. */
	const retryPublish = useCallback(() => {
		setError(null);
		publishStarted.current = false;
		setPhase("ready");
	}, []);

	/**
	 * Back from the identity server, with a session and a handle to account for: mint the
	 * code and hand it to the app without a second question.
	 *
	 * The confirm screen remains for the desktop's flow, which opens this page with no
	 * handle, so nothing there proves the person asked for *this* sign-in. Here the request
	 * began at the app's own handle field and the identity server has already shown what is
	 * being granted, which is the same evidence the confirm screen was asking for.
	 */
	useEffect(() => {
		if (
			purpose !== "login" ||
			!handle ||
			!isAuthenticated ||
			phase !== "ready" ||
			confirmed.current
		)
			return;
		confirmed.current = true;
		void confirm();
	}, [purpose, handle, isAuthenticated, phase, confirm]);

	// The app's own sign-in screen asked for the handle, so the browser leg starts from it:
	// the same OAuth start `/login` performs, carrying this page (challenge and all) as the
	// place to come back to.
	useEffect(() => {
		if (purpose !== "login" || isLoading || isAuthenticated || !handle || signInStarted.current)
			return;
		signInStarted.current = true;
		// The challenge rides along as the enrollment this round trip is for, so the callback
		// mints the app's code itself and the browser never comes back to this page.
		signInWithIdentity(handle, `${location.pathname}${location.search}`, challenge).catch((err) => {
			setError(err instanceof Error ? err.message : "Couldn't reach your identity server.");
			setPhase("error");
		});
	}, [
		purpose,
		isLoading,
		isAuthenticated,
		handle,
		challenge,
		signInWithIdentity,
		location.pathname,
		location.search,
	]);

	/**
	 * The app's publishing grant, with this page as the browser leg.
	 *
	 * The browser needs no Anthers session: the enrollment already names the account, so the
	 * browser's job is the identity server's consent and the state cookie that binds this
	 * callback. The grant is for the account the app is signed in as, whoever is signed in here.
	 */
	useEffect(() => {
		if (purpose !== "publish" || phase !== "ready" || publishStarted.current) return;
		if (!challenge) {
			setError("This permission request is missing its challenge. Start again from the app.");
			setPhase("error");
			return;
		}
		publishStarted.current = true;
		void startPublishGrant();
	}, [purpose, phase, challenge, startPublishGrant]);

	// The publishing grant needs no Anthers session in this browser; only the sign-in flow does.
	if (isLoading && purpose === "login") {
		return (
			<div className="flex justify-center items-center min-h-[60vh]">
				<LoadingSpinner size="lg" />
			</div>
		);
	}

	// No session in this browser yet, for a sign-in.
	if (!isAuthenticated && purpose === "login") {
		// Without a handle there is nothing to start: the person needs the login page, and
		// its `from` carries this whole URL so the challenge survives the detour.
		if (!handle) {
			return <Navigate to="/login" state={{ from: location }} replace />;
		}
		return (
			<div className="max-w-md mx-auto px-4 py-12">
				<div className="card bg-base-200">
					<div className="card-body items-center text-center gap-3">
						{error ? (
							<>
								<h1 className="card-title text-lg">Could not start sign-in</h1>
								<div className="alert alert-error text-sm w-full">
									<span>{error}</span>
								</div>
								<p className="text-sm text-base-content/60">
									Go back to the app and try again, or check the handle.
								</p>
							</>
						) : (
							<>
								<LoadingSpinner size="lg" />
								<p className="text-sm text-base-content/60">
									Taking you to the server that holds {handle}…
								</p>
							</>
						)}
					</div>
				</div>
			</div>
		);
	}

	return (
		<div className="max-w-md mx-auto px-4 py-12">
			<div className="card bg-base-200">
				<div className="card-body">
					{phase === "loading" && (
						<div className="flex justify-center py-6">
							<LoadingSpinner size="lg" />
						</div>
					)}

					{phase === "expired" && (
						<>
							<h1 className="card-title text-lg">
								{purpose === "publish"
									? "This permission request has expired"
									: "This sign-in request has expired"}
							</h1>
							<p className="text-sm text-base-content/60">
								{purpose === "publish" ? (
									"Requests are only valid for a few minutes. Start again from the Anthers app."
								) : (
									<>
										Sign-in requests are only valid for a few minutes.{" "}
										{mobile
											? "Start again from the Anthers app on your phone."
											: "Start again from Anthers Desktop on your computer."}
									</>
								)}
							</p>
						</>
					)}

					{(phase === "ready" || phase === "authorizing" || phase === "error") &&
						(purpose === "publish" ? (
							<>
								<h1 className="card-title text-lg">Approve Publishing?</h1>
								<p className="text-sm text-base-content/60">
									{label ? `The Anthers app on ${label} is asking` : "The Anthers app is asking"}{" "}
									for permission to publish and interact. Your identity server will show what is
									being granted for{" "}
									<span className="font-medium text-base-content">
										{accountHandle ? `@${accountHandle}` : "the account the app holds"}
									</span>{" "}
									before anything changes.
								</p>

								{error && (
									<div className="alert alert-error text-sm mt-2">
										<span>{error}</span>
									</div>
								)}

								{phase === "error" ? (
									<div className="card-actions mt-4">
										<button type="button" className="btn btn-primary btn-sm" onClick={retryPublish}>
											Try again
										</button>
									</div>
								) : (
									<>
										<div className="flex justify-center py-4">
											<LoadingSpinner size="lg" />
										</div>
										<p className="text-sm text-base-content/60">
											Taking you to the server that holds{" "}
											{accountHandle ? `@${accountHandle}` : "the account"}…
										</p>
									</>
								)}
							</>
						) : (
							<>
								<h1 className="card-title text-lg">Sign in to Anthers?</h1>
								<p className="text-sm text-base-content/60">
									This will let{" "}
									{label ? (
										<span className="font-medium text-base-content">{label}</span>
									) : (
										"the Anthers app on your computer"
									)}{" "}
									use your account. You can revoke it any time from{" "}
									<span className="font-medium text-base-content">Settings → Devices</span>.
								</p>

								{error && (
									<div className="alert alert-error text-sm mt-2">
										<span>{error}</span>
									</div>
								)}

								<div className="card-actions mt-4">
									<button
										type="button"
										className="btn btn-primary btn-sm"
										onClick={confirm}
										disabled={phase === "authorizing"}
									>
										{phase === "authorizing" ? "Signing in…" : "Sign in to Studio"}
									</button>
								</div>
							</>
						))}

					{purpose === "login" && phase === "done" && (
						<>
							<h1 className="card-title text-lg">You're signed in</h1>
							<p className="text-sm text-base-content/60">
								{mobile
									? "Return to the Anthers app on your phone — it should be signed in already. You can close this tab."
									: "Return to Anthers on your computer — it should be signed in already. You can close this tab."}
							</p>
						</>
					)}
				</div>
			</div>
		</div>
	);
}
