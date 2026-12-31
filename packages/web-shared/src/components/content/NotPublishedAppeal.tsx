// SPDX-License-Identifier: Apache-2.0
/**
 * Appealing an operator's removal of a Work at the rating standard's not-published line.
 *
 * 🚨 **A removal at the line is the largest consequence the rating standard can impose, and
 * the appeal is not the optional half of it.** A removed Work is not listed and nobody can
 * reach it, so an over-cautious call is total rather than partial, and a removal nobody can
 * contest would leave the whole of that judgment on one operator. The notice says what
 * happened and where the way back is; the form under it is that way.
 *
 * ⭐ **It shows the answer, not just the outcome.** An appeal kept on the record with no
 * reply teaches creators not to file one, so the operator's resolution note is rendered
 * beside the verdict, and an earlier grant stays visible as its own outcome line.
 *
 * ⚠️ **The Work's own `notPublishedAt` is what shows the notice, never the appeal history.**
 * A Work removed a second time still carries the older grant in its history until a new
 * appeal is filed, so reading the newest appeal would hide the notice and the form from a
 * creator whose Work is removed. The server clears `notPublishedAt` on a grant, so the
 * notice clears with the column on the next read.
 */

import { RATING_APPEAL_STATEMENT_MAX } from "@anthers/shared/content-rating";
import { useEffect, useState } from "react";
import { apiFetch } from "../../lib/rpc";

interface Appeal {
	id: number;
	workId: number;
	statement: string;
	status: "open" | "granted" | "upheld";
	resolutionNote: string;
	createdAt: string;
}

interface NotPublishedAppealProps {
	workId: number;
	/** When an operator removed this Work at the not-published line, or null while nothing has. */
	notPublishedAt: string | null | undefined;
}

export default function NotPublishedAppeal({ workId, notPublishedAt }: NotPublishedAppealProps) {
	const [appeals, setAppeals] = useState<Appeal[] | null>(null);
	const [statement, setStatement] = useState("");
	const [sending, setSending] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		if (!notPublishedAt) return;
		let live = true;
		apiFetch(`/api/content/works/${workId}/not-published-appeals`)
			.then(async (res) => {
				if (!res.ok || !live) return;
				const body = (await res.json()) as { appeals: Appeal[] };
				if (live) setAppeals(body.appeals ?? []);
			})
			.catch(() => {});
		return () => {
			live = false;
		};
	}, [workId, notPublishedAt]);

	// The Work's own state shows the notice: the server clears `notPublishedAt` when an appeal
	// is granted, and a later removal sets it again, so the appeal history never decides this.
	if (!notPublishedAt) return null;

	const open = appeals?.find((a) => a.status === "open");
	const settled = (appeals ?? []).filter((a) => a.status !== "open");

	const submit = async () => {
		setSending(true);
		setError(null);
		try {
			const res = await apiFetch(`/api/content/works/${workId}/not-published-appeals`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ statement: statement.trim() }),
			});
			if (!res.ok) {
				const body = (await res.json().catch(() => null)) as { error?: string } | null;
				setError(body?.error || "That appeal couldn't be sent. Please try again.");
				return;
			}
			const body = (await res.json()) as { appeal: Appeal };
			setAppeals((prev) => [body.appeal, ...(prev ?? [])]);
			setStatement("");
		} catch {
			setError("That appeal couldn't be sent. Please try again.");
		} finally {
			setSending(false);
		}
	};

	return (
		<div className="flex flex-col gap-3">
			<div role="alert" className="alert alert-warning text-sm">
				<span>
					An operator removed this Work for reaching the not-published line. It can't be released
					while the removal stands, and an appeal is the way back.
				</span>
			</div>
			<div className="rounded-box border border-base-300 p-4">
				<h4 className="font-semibold text-sm">Appeal This Removal</h4>

				{settled.length > 0 && (
					<ul className="mt-3 flex flex-col gap-2">
						{settled.map((appeal) => (
							<li key={appeal.id} className="text-sm">
								<span
									className={
										appeal.status === "granted"
											? "badge badge-sm badge-success"
											: "badge badge-sm badge-ghost"
									}
								>
									{appeal.status === "granted" ? "Granted" : "Upheld"}
								</span>{" "}
								<span className="text-base-content/70">
									{appeal.status === "granted"
										? "An operator restored this Work."
										: "An operator kept this Work removed."}
								</span>
								{appeal.resolutionNote && (
									<p className="mt-1 text-xs text-base-content/60">{appeal.resolutionNote}</p>
								)}
							</li>
						))}
					</ul>
				)}

				{open ? (
					<p className="mt-3 text-sm text-base-content/70">
						Your appeal is with an operator. We will answer it here.
					</p>
				) : (
					<>
						<p className="mt-1 text-sm text-base-content/70">
							Tell us why this Work doesn't reach the not-published line. An operator reads every
							appeal.
						</p>
						<label className="label mt-2" htmlFor={`not-published-appeal-${workId}`}>
							Your Statement
						</label>
						<textarea
							id={`not-published-appeal-${workId}`}
							aria-label="Your Statement"
							className="textarea w-full"
							rows={3}
							maxLength={RATING_APPEAL_STATEMENT_MAX}
							placeholder="What this Work is about, and why it doesn't reach the not-published line."
							value={statement}
							onChange={(e) => setStatement(e.target.value)}
						/>
						{error && <p className="mt-1 text-sm text-error">{error}</p>}
						<button
							type="button"
							className="btn btn-sm btn-outline mt-2"
							disabled={sending || statement.trim().length < 10}
							onClick={submit}
						>
							{sending ? "Sending…" : "Send Appeal"}
						</button>
					</>
				)}
			</div>
		</div>
	);
}
