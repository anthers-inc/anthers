// SPDX-License-Identifier: Apache-2.0
/**
 * The one confirmation for taking Anthers' ATProto permission back.
 *
 * 🚨 **Disconnecting is a withdrawal, not a settings toggle.** `stopPublishingFor` first takes
 * the Works, posts and projects Anthers published out of the repository, because deleting a
 * record needs the permission being returned, and then revokes the session, which ends every
 * write rather than only publishing. A one-click "revoke" therefore read as an ordinary switch
 * while it removed published things and silenced interactions, so the confirmation states all
 * four consequences before the button:
 *
 * - the Works, posts and projects Anthers published come down;
 * - publishing and interacting stay blocked until the permission is given again;
 * - the comments, reviews, votes and follows the person made stay in their repository;
 * - nothing in the Anthers account is deleted.
 *
 * ⭐ **Both Settings pages render this component**, so the account card and the creator side's ATProto
 * tab cannot drift into two different accounts of the same action.
 */
import { useState } from "react";
import { refreshPublishingState } from "../../lib/publishing";
import { apiFetch } from "../../lib/rpc";

export default function AtprotoDisconnect({
	onDisconnected,
	className = "",
	label = "Disconnect Anthers",
}: {
	/** Called after the server confirms. The caller decides what its surface shows next. */
	onDisconnected: () => void;
	className?: string;
	label?: string;
}) {
	const [confirming, setConfirming] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const disconnect = async () => {
		setBusy(true);
		setError(null);
		try {
			const res = await apiFetch("/api/atproto/publishing/stop", { method: "POST" });
			const body = (await res.json().catch(() => null)) as { error?: string } | null;
			if (!res.ok) throw new Error(body?.error ?? "That couldn't be done. Try again.");
			setConfirming(false);
			// Every mounted reader of the publishing state re-asks: the permission this page
			// revoked is the same one the banners and controls elsewhere are reading.
			refreshPublishingState();
			onDisconnected();
		} catch (err) {
			setError(err instanceof Error ? err.message : "That couldn't be done. Try again.");
		} finally {
			setBusy(false);
		}
	};

	if (!confirming) {
		return (
			<button
				type="button"
				className={`btn btn-sm btn-outline w-fit ${className}`}
				onClick={() => {
					setError(null);
					setConfirming(true);
				}}
			>
				{label}
			</button>
		);
	}

	return (
		<div className={`rounded-box border border-warning/40 bg-warning/10 p-3 ${className}`}>
			<p className="text-sm">
				Anthers will take down the Works, posts and projects it published for you. Publishing and
				interacting stay blocked until you give the permission again. The comments, reviews, votes
				and follows you made stay in your repository, and nothing in your Anthers account is
				deleted.
			</p>
			<div className="mt-3 flex flex-wrap gap-2">
				<button
					type="button"
					className="btn btn-sm btn-warning"
					onClick={() => void disconnect()}
					disabled={busy}
				>
					{busy ? "Disconnecting…" : label}
				</button>
				<button
					type="button"
					className="btn btn-sm btn-ghost"
					onClick={() => {
						setConfirming(false);
						setError(null);
					}}
					disabled={busy}
				>
					Cancel
				</button>
			</div>
			{error && (
				<p role="alert" className="mt-2 text-sm text-error">
					{error}
				</p>
			)}
		</div>
	);
}
