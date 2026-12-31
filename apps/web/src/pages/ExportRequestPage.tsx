// SPDX-License-Identifier: Apache-2.0
/**
 * Requesting a copy of your data with no session — the page for the person who cannot sign in.
 *
 * **This page exists because suspension deletes every session.** `suspendAccount` destroys
 * the account's sessions and `GET /me/export` sits behind `requireAuth`, so the one person
 * whose data right still stands is the one who cannot open Settings to use it. The API's
 * answer is a short-lived link mailed to the account's own verified address
 * (`apps/api/src/services/export-links.ts` carries the rules and the table), and this is the
 * form that asks for it: `POST /api/accounts/export/link` with an address and nothing else.
 *
 * **One success message, whatever the server did.** The endpoint answers the same 200 for
 * an address nobody holds, an unverified one, a suspended one, and a repeat inside the send
 * throttle, so the page has one sentence to show and nothing in it may be read as "this
 * address has an account". It is written conditionally for that reason ("If that address
 * belongs to an Anthers account..."), which is the only wording true for every branch. A
 * page that answered differently would turn the form into an oracle for "is this address
 * registered, and is it suspended?", which is the enumeration the emailed-code design
 * refuses.
 *
 * **The lifetime is the plain words "ten minutes", which are the email's own.** The
 * number lives in `EXPORT_LINK_TTL_MINUTES` in `services/export-links.ts`, and that module
 * imports `node:crypto`, the database client, and the mail service, so it cannot be reached
 * from a browser bundle — and `@anthers/shared` carries no copy of it. If the constant moves
 * to the shared package, read it here instead of the literal, and change the email's unit
 * with it.
 *
 * **Nothing here signs anybody in, mints an account, or chooses a destination.** The
 * account's address on file is the only place a link ever goes, so the one field is the
 * address the person is asking about rather than an address the bundle is sent to. The
 * request goes through `apiFetch` because that is the only door for an API call.
 */

import { usePageTitle } from "@anthers/web-shared/page-title";
import { apiFetch } from "@anthers/web-shared/rpc";
import { useState } from "react";

/** The signed-out request door, and the only endpoint this page talks to. */
const REQUEST_PATH = "/api/accounts/export/link";

/**
 * What the page says after the request came back 200. One string, for every branch the
 * endpoint can take — see the module note for why it is conditional.
 */
const SENT_MESSAGE =
	"If that address belongs to an Anthers account, a link is sent to the address on file. The link downloads your data, works once, and expires in ten minutes. Nothing changes for anyone who did not ask for it.";

/** A refusal from the connection's limiter, the one status the endpoint does answer apart. */
const THROTTLED_MESSAGE = "Too many requests came from this connection, so please try again later.";

/** A network failure or any other status: it must never read as "a link was sent". */
const FAILED_MESSAGE = "Something went wrong sending that request. Try again in a moment.";

/** The inline error for an address the form or the server refuses as malformed. */
const EMAIL_ERROR = "Enter a complete email address, like you@example.com.";

/**
 * A loose shape check, only so an obvious typo is caught before a request goes out. The
 * server's own schema is the authority on what an address is, and its 400 lands on the same
 * inline error below.
 */
const LOOKS_LIKE_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** What came back, in the three shapes the page answers differently. */
type Outcome = "sent" | "throttled" | "failed";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
	return (
		<section className="mt-10">
			<h2 className="mb-3 text-xl font-bold">{title}</h2>
			<div className="space-y-3 leading-relaxed text-base-content/90">{children}</div>
		</section>
	);
}

export default function ExportRequestPage() {
	usePageTitle("Get a Copy of Your Data");
	return (
		<div className="container mx-auto max-w-3xl px-4 py-10">
			<h1 className="text-3xl font-bold">Get a Copy of Your Data</h1>
			<p className="mt-3 text-lg text-base-content/70">
				If you can't sign in to Anthers, you can ask for a copy of your data here. The link goes
				only to the email address on the account, and asking for it does not sign you in.
			</p>

			<Section title="Request a Link">
				<ExportRequestForm />
			</Section>
		</div>
	);
}

/**
 * The one-field form. It posts the address through `apiFetch` and reads nothing back but the
 * status, because the endpoint's body carries no outcome to distinguish.
 */
function ExportRequestForm() {
	const [email, setEmail] = useState("");
	const [fieldError, setFieldError] = useState<string | null>(null);
	const [outcome, setOutcome] = useState<Outcome | null>(null);
	const [submitting, setSubmitting] = useState(false);

	async function handleSubmit(e: React.FormEvent) {
		e.preventDefault();
		if (submitting) return;

		const address = email.trim();
		if (!LOOKS_LIKE_EMAIL.test(address)) {
			setFieldError(EMAIL_ERROR);
			setOutcome(null);
			return;
		}
		setFieldError(null);
		setOutcome(null);
		setSubmitting(true);
		try {
			const res = await apiFetch(REQUEST_PATH, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ email: address }),
			});
			if (res.status === 429) setOutcome("throttled");
			else if (res.status === 400) setFieldError(EMAIL_ERROR);
			else if (res.ok) setOutcome("sent");
			else setOutcome("failed");
		} catch {
			setOutcome("failed");
		} finally {
			setSubmitting(false);
		}
	}

	/**
	 * Editing the address retires the last answer, so a sentence shown for one address is
	 * never read as being about another one.
	 */
	function addressChanged(value: string) {
		setEmail(value);
		setFieldError(null);
		setOutcome(null);
	}

	return (
		<form onSubmit={handleSubmit} className="space-y-4" noValidate>
			<fieldset className="fieldset">
				<label className="label" htmlFor="export-email">
					Email Address
				</label>
				<input
					id="export-email"
					type="email"
					autoComplete="email"
					placeholder="you@example.com"
					className={fieldError ? "input input-error w-full" : "input w-full"}
					aria-invalid={fieldError ? true : undefined}
					aria-describedby={fieldError ? "export-email-error" : undefined}
					value={email}
					onChange={(e) => addressChanged(e.target.value)}
				/>
				{fieldError ? (
					<p id="export-email-error" className="mt-1 text-sm text-error">
						{fieldError}
					</p>
				) : null}
			</fieldset>

			{outcome === "sent" ? (
				<div role="alert" className="alert alert-success">
					<span>{SENT_MESSAGE}</span>
				</div>
			) : null}
			{outcome === "throttled" ? (
				<div role="alert" className="alert alert-warning">
					<span>{THROTTLED_MESSAGE}</span>
				</div>
			) : null}
			{outcome === "failed" ? (
				<div role="alert" className="alert alert-error">
					<span>{FAILED_MESSAGE}</span>
				</div>
			) : null}

			<button type="submit" className="btn btn-primary" disabled={submitting}>
				{submitting ? "Sending…" : "Send Link"}
			</button>
		</form>
	);
}
