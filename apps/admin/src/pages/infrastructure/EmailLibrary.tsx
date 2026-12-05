// SPDX-License-Identifier: Apache-2.0
/**
 * Email Library: every standard and automatic email Anthers sends, rendered with placeholder
 * data, and a test send of any of them.
 *
 * The point is cataloging and evaluating the templates as they really are — the preview
 * renders through the same template the product sends, never a second renderer, and every
 * entry carries example data only (nothing here reads production rows). The send posts one
 * template to the library's fixed recipient, one at a time by a button press: in a dev
 * session the mail catcher at `http://localhost:8025` shows it, and a public console sends
 * through Resend for real. The inbox preview is why the iframe is what it is — mail HTML
 * lives inside providers' markup with its own cascade, so `srcDoc` shows the body as a
 * message would carry it, `sandbox=""` keeps scripts and navigation out.
 *
 * 🚨 **The screen does not make an operator find the destination in a paragraph.** The
 * fixed recipient is stated once for the whole catalog, the transport that actually carries
 * the send is named from the server's own answer, and each card's result appears in a live
 * status beside the button that caused it. Seventeen previews are enough length without
 * repeating the same helper sentence under each one.
 */

import { useState } from "react";
import { Link } from "react-router-dom";
import { type MailTransport, TransportNote } from "../../components/mail-transport";
import { ReadFailure, StaleRead } from "../../components/read-state";
import { Loading, PageHeader, SectionHeading } from "../../components/ui";
import { adminPost, useAdminData } from "../../lib/load";

interface LibraryEntry {
	id: string;
	group: string;
	label: string;
	description: string;
	subject: string;
	html: string;
}

interface LibraryResponse {
	recipient: string;
	/**
	 * Where a test send really goes in this process. `mail-catcher` is a dev session's
	 * Mailpit, `provider` is Resend, and `none` means no key and no catcher are configured.
	 */
	transport: MailTransport;
	entries: LibraryEntry[];
}

/** What a test send answered: sent means provider acceptance, not arrival. */
interface SendResult {
	to: string;
	subject: string;
	sent: boolean;
	messageId: string | null;
}

type SendState =
	| { tone: "idle" }
	| { tone: "sending" }
	| { tone: "success"; message: string }
	| { tone: "error"; message: string };

/** A stable, readable anchor for a group heading and each entry. */
function groupAnchor(group: string): string {
	return `library-group-${group
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-|-$/g, "")}`;
}

function entryAnchor(id: string): string {
	return `library-${id}`;
}

/**
 * One template's preview.
 *
 * The frame is deliberately short so seventeen of them stay navigable; the page says the
 * message scrolls rather than leaving a cut-off body looking broken, and Expand gives the
 * whole message without turning the catalog into one endless column.
 */
function EmailPreview({ entry }: { entry: LibraryEntry }) {
	const [expanded, setExpanded] = useState(false);
	const frameId = `${entryAnchor(entry.id)}-preview`;
	return (
		<div className="mt-3">
			<div className="flex justify-end">
				<button
					type="button"
					className="btn btn-ghost btn-xs"
					aria-expanded={expanded}
					aria-controls={frameId}
					onClick={() => setExpanded((open) => !open)}
				>
					{expanded ? "Shrink Preview" : "Expand Preview"}
				</button>
			</div>
			<iframe
				id={frameId}
				title={`Preview of the ${entry.label} email`}
				srcDoc={entry.html}
				sandbox=""
				className={`mt-1 w-full rounded border border-base-300 bg-white ${
					expanded ? "h-[1200px]" : "h-[560px]"
				}`}
			/>
		</div>
	);
}

/** The sentence that names the destination when the send is accepted. */
function sentMessage(transport: LibraryResponse["transport"], to: string): string {
	if (transport.kind === "mail-catcher") {
		return `Accepted by the local mail catcher at ${transport.url}.`;
	}
	if (transport.kind === "provider") {
		return `Sent to ${to}. The provider accepted it; arrival is not confirmed.`;
	}
	return "The send was accepted, but no destination is configured here.";
}

function notSentMessage(transport: LibraryResponse["transport"]): string {
	if (transport.kind === "none") return "No destination is configured here, so nothing was sent.";
	if (transport.kind === "mail-catcher") return "The mail catcher refused it; nothing was sent.";
	return "The provider did not accept the send.";
}

/** One template: its description, the subject line the send carries, preview, and the send. */
function EmailCard({
	entry,
	transport,
	stale,
}: {
	entry: LibraryEntry;
	transport: LibraryResponse["transport"];
	/** True when the catalog is the last good answer and a later read failed. */
	stale: boolean;
}) {
	const [busy, setBusy] = useState(false);
	const [state, setState] = useState<SendState>({ tone: "idle" });
	const statusId = `send-status-${entry.id}`;

	const send = async () => {
		if (stale) return;
		setBusy(true);
		setState({ tone: "sending" });
		const result = await adminPost<SendResult>("/api/admin/email-library/send", {
			id: entry.id,
		});
		setBusy(false);
		if (!result.ok) {
			setState({ tone: "error", message: result.error });
			return;
		}
		setState(
			result.data.sent
				? { tone: "success", message: sentMessage(transport, result.data.to) }
				: { tone: "error", message: notSentMessage(transport) },
		);
	};

	const status =
		state.tone === "sending"
			? "Sending…"
			: state.tone === "success" || state.tone === "error"
				? state.message
				: "";
	const statusTone =
		state.tone === "error"
			? "text-error"
			: state.tone === "success"
				? "text-success"
				: "text-base-content/60";

	return (
		<article
			id={entryAnchor(entry.id)}
			className="scroll-mt-24 rounded-box border border-base-300 bg-base-100 p-4"
		>
			<div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
				<div className="min-w-0">
					<h3 className="text-sm font-semibold">{entry.label}</h3>
					<p className="mt-1 text-xs text-pretty text-base-content/70">{entry.description}</p>
					<p className="mt-1 break-words text-xs text-base-content/60">
						subject: <span className="italic">{entry.subject}</span>
					</p>
				</div>
				<div className="flex shrink-0 flex-col items-start gap-1 sm:items-end">
					<button
						type="button"
						className="btn btn-sm"
						onClick={send}
						disabled={busy || stale}
						title={stale ? "The library is stale. Refresh before sending a test." : undefined}
						aria-describedby={statusId}
					>
						Send Test
					</button>
					<p
						id={statusId}
						role="status"
						aria-live="polite"
						className={`min-h-4 max-w-[20rem] text-left text-xs text-pretty sm:text-right ${statusTone}`}
					>
						{status}
					</p>
				</div>
			</div>
			<EmailPreview entry={entry} />
		</article>
	);
}

function GroupSection({
	group,
	entries,
	transport,
	stale,
}: {
	group: string;
	entries: LibraryEntry[];
	transport: LibraryResponse["transport"];
	stale: boolean;
}) {
	return (
		<section id={groupAnchor(group)} className="mb-6 scroll-mt-20">
			<SectionHeading>
				{group} ({entries.length})
			</SectionHeading>
			<div className="flex flex-col gap-4">
				{entries.map((entry) => (
					<EmailCard key={entry.id} entry={entry} transport={transport} stale={stale} />
				))}
			</div>
		</section>
	);
}

export default function EmailLibrary() {
	const { state, data, loading, reload } = useAdminData<LibraryResponse>(
		"/api/admin/email-library",
	);
	/** The catalog on screen is the last good answer and a later read failed. */
	const stale = state.kind === "stale";

	const groups: string[] = [];
	const byGroup = new Map<string, LibraryEntry[]>();
	for (const entry of data?.entries ?? []) {
		if (!byGroup.has(entry.group)) {
			groups.push(entry.group);
			byGroup.set(entry.group, []);
		}
		byGroup.get(entry.group)?.push(entry);
	}

	return (
		<div>
			<PageHeader
				title="Email Library"
				description={
					data === null
						? "Every standard and automatic email Anthers sends, rendered with placeholder data."
						: `Every standard and automatic email Anthers sends, rendered with placeholder data. ${data.entries.length} templates are in the catalog.`
				}
				onRefresh={reload}
				loading={loading}
			/>

			{/* The catalog's sibling tool, named where an operator already looks for mail. The
			    link is a separate page so composing does not bury seventeen previews. */}
			<div className="mb-6 flex flex-col gap-3 rounded-box border border-base-300 bg-base-100 p-4 sm:flex-row sm:items-center sm:justify-between">
				<div>
					<h2 className="text-sm font-semibold">Send to a Group</h2>
					<p className="mt-1 text-sm text-pretty text-base-content/70">
						Write one message and choose who receives it. The recipients and the rendered message
						are shown before anything sends.
					</p>
				</div>
				<Link className="btn btn-sm shrink-0" to="/infrastructure/email-library/compose">
					Write a One-Off Message
				</Link>
			</div>

			{/* Only a successful read licenses a template, a preview or a send. A failed refresh
			    keeps the catalog under the banner's as-of time, with every test send closed
			    until something answers. */}
			{state.kind === "failed" && (
				<ReadFailure what="the email library" error={state.error} onRetry={reload} />
			)}
			{state.kind === "stale" && (
				<StaleRead
					what="the email library"
					asOf={state.asOf}
					error={state.error}
					onRetry={reload}
				/>
			)}
			{state.kind === "loading" && <Loading />}

			{data && (
				<>
					<div className="mb-6 rounded-box border border-base-300 bg-base-100 p-4 text-sm text-pretty text-base-content/80">
						<p>
							Each “Send Test” posts that one template, with the example content shown, to{" "}
							<span className="font-medium">{data.recipient}</span>. Sends are one at a time, never
							a batch. <TransportNote transport={data.transport} />
						</p>
						<p className="mt-2 text-xs text-base-content/60">
							Previews are fixed-height and scroll inside their frames; “Expand Preview” opens the
							whole message. All names, addresses, amounts and references in the previews are
							invented example data.
						</p>
						{stale && (
							<p className="mt-2 text-sm text-warning">
								Test sends are disabled until the library refreshes.
							</p>
						)}
					</div>

					<nav
						aria-labelledby="email-library-index"
						className="mb-6 rounded-box border border-base-300 bg-base-100 p-4"
					>
						<h2 id="email-library-index" className="text-sm font-semibold">
							Jump to a Template
						</h2>
						<div className="mt-3 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
							{groups.map((group) => {
								const entries = byGroup.get(group) ?? [];
								return (
									<div key={group}>
										<a
											className="link link-hover text-sm font-semibold"
											href={`#${groupAnchor(group)}`}
										>
											{group} ({entries.length})
										</a>
										<ul className="mt-1 flex flex-col gap-0.5 text-xs">
											{entries.map((entry) => (
												<li key={entry.id}>
													<a className="link link-hover" href={`#${entryAnchor(entry.id)}`}>
														{entry.label}
													</a>
												</li>
											))}
										</ul>
									</div>
								);
							})}
						</div>
					</nav>

					{groups.map((group) => (
						<GroupSection
							key={group}
							group={group}
							entries={byGroup.get(group) ?? []}
							transport={data.transport}
							stale={stale}
						/>
					))}
				</>
			)}
		</div>
	);
}
