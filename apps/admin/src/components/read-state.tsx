// SPDX-License-Identifier: Apache-2.0
/**
 * The two banners an admin read owes a reader: the failure that has no answer behind it, and
 * the failure that has an older answer still on screen.
 *
 * 🚨 **Neither banner is decoration and neither is optional.** A failure with no Retry is a
 * dead end, so the button is part of the failure rather than a nicety beside it; and a stale
 * answer with no timestamp reads as a current one, so the as-of line is part of the stale
 * state rather than a detail a screen may drop. A screen using these never has to invent
 * either half, which is what keeps the two queues that use them — and the screens later
 * slices bring onto the same contract — saying the same thing about the same facts.
 *
 * The banners say only what the read knows. They never name what is missing ("no issues",
 * "no disputes") — the caller's empty state does that, and only a successful read licenses
 * it.
 */
import { ArrowPathIcon } from "@heroicons/react/24/outline";

function dateTime(at: Date): string {
	return at.toLocaleString(undefined, {
		year: "numeric",
		month: "short",
		day: "numeric",
		hour: "numeric",
		minute: "2-digit",
	});
}

/** The read failed and there is no answer to show. `what` names the read, lower-cased. */
export function ReadFailure({
	what,
	error,
	onRetry,
}: {
	what: string;
	error: string;
	onRetry: () => void;
}) {
	return (
		<div role="alert" className="alert alert-error mb-4">
			<span>
				Could not read {what}: {error}
			</span>
			<button type="button" className="btn btn-ghost btn-xs gap-1" onClick={onRetry}>
				<ArrowPathIcon className="h-3.5 w-3.5" />
				Retry
			</button>
		</div>
	);
}

/** A later read failed, and the answer on screen is the last good one. `what` names the read. */
export function StaleRead({
	what,
	asOf,
	error,
	onRetry,
}: {
	what: string;
	asOf: Date;
	error: string;
	onRetry: () => void;
}) {
	return (
		<div role="alert" className="alert alert-warning mb-4">
			<span>
				Showing {what} as of {dateTime(asOf)}. A refresh failed: {error}
			</span>
			<button type="button" className="btn btn-ghost btn-xs gap-1" onClick={onRetry}>
				<ArrowPathIcon className="h-3.5 w-3.5" />
				Retry
			</button>
		</div>
	);
}
