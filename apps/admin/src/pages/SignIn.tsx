// SPDX-License-Identifier: Apache-2.0
/**
 * Signing in to the admin app: an address, then the code sent to it.
 *
 * 🚨 **The first step says the same thing whether or not the address has an admin account**, and
 * so does the resend: the API answers identically either way, and this page must not undo that by
 * saying more. The only errors it shows are the ones that are about this browser — no connection,
 * too many requests — never about whether the address exists.
 *
 * The code field is the one-time-code field a password manager fills, and it is focused when the
 * step changes so the next keystroke lands where the code goes. The server trims and uppercases
 * the code (`spendEmailedCode`), so this page sends exactly what was typed rather than normalizing
 * a second time and quietly disagreeing with the door.
 */
import { apiFetch } from "@anthers/web-shared/rpc";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { useSession } from "../lib/session";

/**
 * How long the page waits before offering another code.
 *
 * Matches `SIGNUP_CODE_RESEND_MS` in `apps/api/src/services/signup-codes.ts`, which is the
 * server's own minimum gap. This is only the button's state: the server still decides, and a
 * request that gets through early is a quiet no-op rather than an error.
 */
const RESEND_COOLDOWN_SECONDS = 60;
const CODE_EXPIRY_MINUTES = 10;

const START_ERROR = "Couldn't send a code. Check the address and try again.";
const VERIFY_ERROR = "That code didn't work. Check it, or ask for a new one.";
const START_RATE_LIMIT =
	"Too many codes have been requested from this connection. Wait a minute and try again.";
const VERIFY_RATE_LIMIT = "Too many attempts from this connection. Wait a minute and try again.";

export default function SignIn() {
	const { refresh } = useSession();
	const [email, setEmail] = useState("");
	const [code, setCode] = useState("");
	const [step, setStep] = useState<"email" | "code">("email");
	const [busy, setBusy] = useState<"start" | "verify" | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const [resendAt, setResendAt] = useState<number | null>(null);
	const [now, setNow] = useState(() => Date.now());

	const emailRef = useRef<HTMLInputElement>(null);
	const codeRef = useRef<HTMLInputElement>(null);
	const previousStep = useRef(step);
	const focusCodeAfterResend = useRef(false);
	const errorId = useId();
	const noticeId = useId();

	// A step change is a deliberate move: the cursor belongs in the field the step exists for.
	// The first render is left alone so the page does not steal focus from the address bar.
	useEffect(() => {
		if (previousStep.current === step) return;
		previousStep.current = step;
		if (step === "code") codeRef.current?.focus();
		else emailRef.current?.focus();
	}, [step]);

	// A refused code focuses its own field again, after the render that re-enabled it. Calling
	// focus beside `setBusy(null)` would land on a still-disabled input and silently do nothing.
	useEffect(() => {
		if (!error || busy !== null) return;
		(step === "code" ? codeRef : emailRef).current?.focus();
	}, [error, busy, step]);

	// Resending clears the field, and the cursor belongs back in it once the request has settled.
	useEffect(() => {
		if (busy !== null || !focusCodeAfterResend.current) return;
		focusCodeAfterResend.current = false;
		codeRef.current?.focus();
	}, [busy]);

	// The resend countdown ticks only while it has something to count, and clears itself at zero.
	useEffect(() => {
		if (resendAt === null) return;
		const timer = window.setInterval(() => {
			if (Date.now() >= resendAt) {
				setResendAt(null);
				return;
			}
			setNow(Date.now());
		}, 1000);
		return () => window.clearInterval(timer);
	}, [resendAt]);

	const secondsUntilResend =
		resendAt === null ? 0 : Math.max(0, Math.ceil((resendAt - now) / 1000));

	/** Ask for a code. The answer is identical for every address, so it is not inspected for one. */
	async function requestCode(): Promise<boolean> {
		setBusy("start");
		setError(null);
		setNotice(null);
		const res = await apiFetch("/api/admin/auth/signin/start", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ email: email.trim() }),
		}).catch(() => null);
		setBusy(null);
		if (!res?.ok) {
			setError(res?.status === 429 ? START_RATE_LIMIT : START_ERROR);
			return false;
		}
		return true;
	}

	function startCooldown() {
		const at = Date.now() + RESEND_COOLDOWN_SECONDS * 1000;
		setNow(Date.now());
		setResendAt(at);
	}

	async function sendCode(event: FormEvent) {
		event.preventDefault();
		if (!(await requestCode())) return;
		startCooldown();
		setStep("code");
	}

	async function resend() {
		if (secondsUntilResend > 0) return;
		if (!(await requestCode())) return;
		startCooldown();
		setCode("");
		setNotice(
			`If ${email.trim()} has an admin account, another code is on its way. It expires in ${CODE_EXPIRY_MINUTES} minutes.`,
		);
		focusCodeAfterResend.current = true;
	}

	async function verify(event: FormEvent) {
		event.preventDefault();
		setBusy("verify");
		setError(null);
		setNotice(null);
		const res = await apiFetch("/api/admin/auth/signin/verify", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ email: email.trim(), code }),
		}).catch(() => null);
		if (!res?.ok) {
			const body = (await res?.json().catch(() => null)) as { error?: string } | null;
			const message = res?.status === 429 ? VERIFY_RATE_LIMIT : (body?.error ?? VERIFY_ERROR);
			setError(message);
			setBusy(null);
			return;
		}
		await refresh();
	}

	function useDifferentAddress() {
		setStep("email");
		setCode("");
		setError(null);
		setNotice(null);
		setResendAt(null);
	}

	return (
		<main className="flex min-h-screen items-center justify-center bg-base-200 px-4 py-10">
			<div className="w-full max-w-sm rounded-box border border-base-300 bg-base-100 p-6">
				<h1 className="text-xl font-bold">Anthers Admin</h1>
				<h2 className="mt-1 mb-4 text-sm font-medium text-base-content/70">
					{step === "email" ? "Step 1 of 2: Your Address" : "Step 2 of 2: Enter the Code"}
				</h2>

				{step === "email" ? (
					<form onSubmit={sendCode} className="space-y-4" aria-busy={busy === "start"}>
						<p className="text-sm text-base-content/60">
							Sign in with the address your admin account uses, and we'll send you a code.
						</p>
						<label className="form-control block">
							<span className="label-text mb-1 block text-sm">Email Address</span>
							<input
								ref={emailRef}
								type="email"
								className="input input-bordered w-full"
								value={email}
								onInput={(e) => setEmail(e.currentTarget.value)}
								autoComplete="email"
								aria-invalid={error ? true : undefined}
								aria-describedby={error ? errorId : undefined}
								disabled={busy !== null}
								required
							/>
						</label>
						{error && (
							<div id={errorId} role="alert" className="alert alert-error">
								<span>{error}</span>
							</div>
						)}
						<button type="submit" className="btn btn-primary w-full" disabled={busy !== null}>
							{busy === "start" ? "Sending…" : "Send a Code"}
						</button>
					</form>
				) : (
					<form onSubmit={verify} className="space-y-4" aria-busy={busy === "verify"}>
						<p className="text-sm text-base-content/60">
							If {email.trim()} has an admin account, a code is on its way. It expires in{" "}
							{CODE_EXPIRY_MINUTES} minutes.
						</p>
						<label className="form-control block">
							<span className="label-text mb-1 block text-sm">Code</span>
							<input
								ref={codeRef}
								className="input input-bordered w-full font-mono uppercase tracking-widest"
								value={code}
								onInput={(e) => setCode(e.currentTarget.value)}
								maxLength={6}
								autoComplete="one-time-code"
								autoCapitalize="characters"
								spellCheck={false}
								aria-invalid={error ? true : undefined}
								aria-describedby={error ? errorId : undefined}
								disabled={busy !== null}
								required
							/>
						</label>
						{error && (
							<div id={errorId} role="alert" className="alert alert-error">
								<span>{error}</span>
							</div>
						)}
						{notice && (
							<div id={noticeId} role="status" className="alert alert-success">
								<span>{notice}</span>
							</div>
						)}
						<button type="submit" className="btn btn-primary w-full" disabled={busy !== null}>
							{busy === "verify" ? "Signing In…" : "Sign In"}
						</button>
						<div className="flex flex-col gap-1">
							<button
								type="button"
								className="btn btn-ghost btn-sm w-full"
								onClick={() => void resend()}
								disabled={busy !== null || secondsUntilResend > 0}
							>
								{busy === "start"
									? "Sending…"
									: secondsUntilResend > 0
										? `Send a New Code (${secondsUntilResend}s)`
										: "Send a New Code"}
							</button>
							<button
								type="button"
								className="btn btn-ghost btn-sm w-full"
								onClick={useDifferentAddress}
								disabled={busy !== null}
							>
								Use a Different Address
							</button>
						</div>
					</form>
				)}
			</div>
		</main>
	);
}
