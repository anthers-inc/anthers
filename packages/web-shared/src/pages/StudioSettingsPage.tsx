// SPDX-License-Identifier: Apache-2.0
/**
 * Studio Settings — the creator-operational settings that live on the Studio side of
 * the boundary: what the creator has earned, the Communications table for creator
 * emails, the account's AT Protocol connection, and the collaborations they share.
 * Account settings (profile, password, email, identity, the become-a-creator toggle)
 * stay on anthers.org/settings, and the Badge Maker is on the creator's own profile, in
 * the Badges tab beside the ladder it edits.
 *
 * ⭐ **Tabs, because the page outgrew a single column.** The same URL-carried `?tab=`
 * rule and visited-tab mounting the account settings page uses; the Collabs tab is the
 * creator home for Badge invitations and publisher handovers, and the place Collab Work
 * invitations will land when they ship.
 *
 * ⭐ **The signed-in account card at the top is the one account control this page does
 * carry**, because ending the session belongs wherever a person is working: it is the
 * same shared card as the user settings page's Account tab, and the only way to log out
 * now that the header carries no account menu at all.
 *
 * ⚠️ **Payout setup is not here.** Its surface is the Studio's Payments tab
 * (`/studio/payments`), which is also where Connect's return legs land and where Stripe's
 * requirements, schedule and balance are shown. A Settings card that only linked there
 * was redundant with the nav (removed 2026-10-19).
 */
import {
	CREATOR_EMAIL_KINDS,
	type CreatorEmailKind,
	type CreatorEmailMode,
	resolvedCreatorEmailDelivery,
} from "@anthers/shared/creator-emails";
import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import CollaborationsInbox, {
	useCollaborationsInbox,
} from "../components/account/CollaborationsInbox";
import DiscordCard from "../components/account/DiscordCard";
import SignedInAccountCard from "../components/account/SignedInAccountCard";
import { EarningsBasis } from "../components/economics/EarningsBasis";
import { useAuth } from "../lib/auth";
import type { PublishingState } from "../lib/publishing";
import { RequestFailure, useResource } from "../lib/request-state";
import { apiFetch, client } from "../lib/rpc";
import { useSidebar } from "../lib/sidebar";
import { sidebarRowClass } from "../lib/sidebar-row-class";
import type { CreatorEarnings } from "../lib/types";

/** The order and copy of the Studio's Communications table. */
const CREATOR_EMAIL_COPY: Record<CreatorEmailKind, { label: string; hint: string }> = {
	sale: {
		label: "Sales",
		hint: "An email each time somebody buys one of your Works.",
	},
	refund: {
		label: "Refunds",
		hint: "An email each time a sale on your work is refunded.",
	},
	payout: {
		label: "Payouts",
		hint: "An email each time money moves to your Stripe balance.",
	},
};

/**
 * Communications — every creator email Anthers offers, with one switch each.
 *
 * ⭐ **One row per kind, because the old single switch bundled three different mails.**
 * A creator who wants payout mail but not a message per sale had no way to say it. The
 * kinds are the shared registry's, so a control cannot appear for a mail Anthers never
 * sends; app notifications are a later column on the same table once they exist for
 * these alerts, which is why this reads as a table rather than a list of toggles.
 *
 * ⚠️ **The write carries the whole map**, the same rule the Notifications section uses:
 * the page holds every kind's state, and a per-key patch would need a story for setting
 * one back to the default.
 */
function CommunicationsSection() {
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);

	/**
	 * 🚨 **A failed read is not "nothing to configure".** This card used to render nothing at
	 * all until the read answered, so a refusal or a dropped connection looked like a creator
	 * with no email settings rather than a request that never came back.
	 */
	const resource = useResource<Record<CreatorEmailKind, CreatorEmailMode>>(
		"creator-communications",
		async () => {
			const res = await apiFetch("/api/accounts/me");
			if (!res.ok) throw new Error("Could not load your email settings.");
			const body = (await res.json()) as {
				user: { creatorEmailDelivery?: Record<string, string> };
			};
			return resolvedCreatorEmailDelivery(body.user.creatorEmailDelivery);
		},
		"Could not load your email settings.",
	);
	const modes = resource.data;

	async function setMode(kind: CreatorEmailKind, mode: CreatorEmailMode) {
		if (!modes) return;
		const before = modes;
		const next = { ...modes, [kind]: mode };
		resource.setData(next); // Optimistic; snap back on refusal.
		setSaving(true);
		setError(null);
		try {
			const res = await apiFetch("/api/accounts/me", {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ creatorEmailDelivery: next }),
			});
			if (!res.ok) throw new Error(String(res.status));
		} catch {
			resource.setData(before);
			setError("Couldn't save that. Try again.");
		} finally {
			setSaving(false);
		}
	}

	return (
		<div className="card bg-base-200">
			<div className="card-body">
				<h3 className="card-title text-lg">Communications</h3>
				<p className="text-sm text-base-content/60">
					What Anthers emails you about your work and your money. Each one is on unless you turn it
					off.
				</p>

				{error && (
					<div className="alert alert-error text-sm">
						<span>{error}</span>
					</div>
				)}
				{resource.error && <RequestFailure message={resource.error} onRetry={resource.reload} />}
				{resource.firstLoad && (
					<p className="text-sm text-base-content/50">Loading your email settings…</p>
				)}

				{modes !== null && (
					<table className="table mt-1">
						<thead>
							<tr>
								<th>Alert</th>
								<th className="text-right">Delivery</th>
							</tr>
						</thead>
						<tbody>
							{CREATOR_EMAIL_KINDS.map((kind) => {
								const copy = CREATOR_EMAIL_COPY[kind];
								const mode = modes[kind];
								return (
									<tr key={kind}>
										<td>
											<span className="text-sm font-medium">{copy.label}</span>
											<p className="text-xs text-base-content/50">{copy.hint}</p>
										</td>
										<td className="text-right">
											<fieldset className="join border-0 p-0 m-0">
												<legend className="sr-only">
													How {copy.label.toLowerCase()} reach you
												</legend>
												<button
													type="button"
													className={`btn btn-xs join-item w-16 ${mode === "none" ? "btn-primary" : "btn-outline"}`}
													aria-pressed={mode === "none"}
													disabled={saving}
													onClick={() => setMode(kind, "none")}
												>
													None
												</button>
												<button
													type="button"
													className={`btn btn-xs join-item w-16 ${mode === "email" ? "btn-primary" : "btn-outline"}`}
													aria-pressed={mode === "email"}
													disabled={saving}
													onClick={() => setMode(kind, "email")}
												>
													Email
												</button>
											</fieldset>
										</td>
									</tr>
								);
							})}
						</tbody>
					</table>
				)}
			</div>
		</div>
	);
}

/** The record types the card lists, in publishing order, and what to call them. */
const RECORD_LABELS: Record<PublishingState["records"][number]["kind"], string> = {
	work: "Works",
	post: "Posts",
	project: "Projects",
	comment: "Comments",
	review: "Reviews",
	vote: "Votes",
	follow: "Follows",
	creditAcceptance: "Credit Acceptances",
};

/** Taproot's viewer for one collection in one repository. */
function taprootUrl(did: string, collection: string): string {
	return `https://atproto.at/uri/at://${did}/${collection}`;
}

/**
 * The account's connection to the AT Protocol, and what Anthers has published through it.
 *
 * ⭐ **The card leads with the records rather than with the permission.** Publishing is
 * load-bearing — an identity Anthers can write to is mandatory — so a card built around
 * granting and revoking described a routine permission as a decision the creator was
 * making. What they actually want to see is their footprint, with the revoke control
 * kept but demoted to a sentence, which is the one thing that still has to be possible.
 *
 * ⚠️ **A hosted identity has no grant to revoke.** Anthers holds its keys and publishes
 * through them; there is no OAuth scope to hand back, and a button implying one would be
 * a lie. Closing the account is the way to remove that identity, so the card says that
 * rather than offering a control that does nothing.
 *
 * ⚠️ **The counts are Anthers' own record, not a network read.** Each is the number of
 * rows carrying an `atproto_uri` for this identity — what Anthers believes it published,
 * which is the claim the rest of the product makes too.
 */
function AtmospherePublishingSection() {
	const { grantPublishing } = useAuth();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [searchParams] = useSearchParams();

	const outcome = searchParams.get("publishing");

	/**
	 * 🚨 **A failed read used to make this card disappear**, which is indistinguishable from
	 * an account with nothing to connect and leaves no way back. The failure now says what
	 * happened and offers a Retry; the card's genuine "nothing to show" cases stay silent.
	 */
	const resource = useResource<PublishingState>(
		"atproto-publishing",
		async () => {
			const res = await apiFetch("/api/atproto/publishing");
			if (!res.ok) throw new Error("Could not read your ATProto connection.");
			return (await res.json()) as PublishingState;
		},
		"Could not read your ATProto connection.",
	);
	const state = resource.data;
	const load = resource.reload;

	if (resource.firstLoad) {
		return (
			<div className="card bg-base-200">
				<div className="card-body">
					<h3 className="card-title text-lg">Your ATProto Connection</h3>
					<p className="text-sm text-base-content/50">Reading your connection…</p>
				</div>
			</div>
		);
	}
	if (resource.error || !state) {
		return (
			<div className="card bg-base-200">
				<div className="card-body">
					<h3 className="card-title text-lg">Your ATProto Connection</h3>
					<RequestFailure
						message={resource.error ?? "Could not read your ATProto connection."}
						onRetry={resource.reload}
						className=""
					/>
				</div>
			</div>
		);
	}
	// No such account — every account holds an identity, so this is a failed read, not a state.
	if (state.route === "none") return null;
	// Nothing granted and no way to ask — say nothing rather than warn about a closed door.
	if (state.route === "ungranted" && !state.offered) return null;

	// Either tier missing is a connection that cannot do what the account does.
	const needsPermission = state.route === "ungranted" || state.interactions === "ungranted";
	const hosted = state.route === "hosted";

	const handleGrant = async () => {
		setBusy(true);
		setError(null);
		try {
			await grantPublishing();
			// A packaged shell finishes in place; a browser navigates away before this runs.
			load();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Couldn't start the Bluesky permission.");
		} finally {
			setBusy(false);
		}
	};

	const handleStop = async () => {
		setBusy(true);
		setError(null);
		try {
			const res = await apiFetch("/api/atproto/publishing/stop", { method: "POST" });
			if (!res.ok) {
				const body = (await res.json().catch(() => null)) as { error?: string } | null;
				throw new Error(body?.error ?? "Couldn't revoke the permission.");
			}
			load();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Couldn't revoke the permission.");
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="card bg-base-200">
			<div className="card-body">
				<h3 className="card-title text-lg">Your ATProto Connection</h3>

				{outcome === "on" && (
					<div className="alert alert-success text-sm">
						<span>Your records are on their way to your repository.</span>
					</div>
				)}
				{error && (
					<div className="alert alert-error text-sm">
						<span>{error}</span>
					</div>
				)}

				<p className="text-sm text-base-content/70">
					All of your publicly accessible Anthers content and interactions are recorded in the{" "}
					<a
						href="https://atproto.com"
						className="link link-hover"
						target="_blank"
						rel="noreferrer"
					>
						Atmosphere
					</a>
					, an open format for social data that ensures your data is owned by you, portable for use
					elsewhere, and legible to any app that wants to interact with it. Here's where you can
					find all of the records published to your identity from Anthers:
				</p>

				{state.did && (
					<table className="table table-sm mt-1">
						<thead>
							<tr>
								<th>Record Type</th>
								<th className="text-right">Published</th>
								<th className="text-right">Taproot</th>
							</tr>
						</thead>
						<tbody>
							{state.records.map((record) => (
								<tr key={record.kind}>
									<td className="text-sm">{RECORD_LABELS[record.kind] ?? record.kind}</td>
									<td className="text-right text-sm tabular-nums">{record.count}</td>
									<td className="text-right">
										<a
											href={taprootUrl(state.did as string, record.collection)}
											className="link link-hover text-xs"
											target="_blank"
											rel="noreferrer"
										>
											View
										</a>
									</td>
								</tr>
							))}
						</tbody>
					</table>
				)}

				{needsPermission ? (
					<div className="rounded-box border border-warning/40 p-3">
						<p className="text-sm">
							{outcome === "declined" && <strong>No permission was given.</strong>} Anthers can't
							publish or interact for you until it can write to your repository.
						</p>
						{state.offered && (
							<button
								type="button"
								className="btn btn-primary btn-sm mt-2"
								onClick={handleGrant}
								disabled={busy}
							>
								{busy ? "Starting…" : "Give Permission"}
							</button>
						)}
					</div>
				) : hosted ? (
					state.hostedCredential === "missing" ? (
						<div className="rounded-box border border-warning/40 p-3">
							<p className="text-sm">
								Anthers has no way into your identity right now, so nothing you publish, post or
								save reaches the network until it does. Everything already there is untouched.
							</p>
							<p className="text-sm mt-2">
								<a href="/settings" className="link link-hover">
									Set your identity's password
								</a>{" "}
								and Anthers is back in touch with it.
							</p>
						</div>
					) : (
						<p className="text-xs text-base-content/50">
							Anthers hosts this identity and holds a session for it, so there is no separate
							permission to revoke. Closing your account is what removes it.
						</p>
					)
				) : (
					<p className="text-xs text-base-content/50">
						If you're having an issue with the ATProto connection or need to shut it off for any
						reason,{" "}
						<button type="button" className="link link-hover" onClick={handleStop} disabled={busy}>
							{busy ? "Revoking…" : "click here to Revoke Permissions"}
						</button>
						. Note that if you revoke ATProto permissions, you won't be able to post or interact
						from this account until you grant the permissions again. Think of this like unplugging
						the Ethernet cable from your account. Revoking also takes down the Works, posts and
						projects Anthers published for you.
					</p>
				)}
			</div>
		</div>
	);
}

function money(amount: string | number): string {
	return `$${Number(amount).toFixed(2)}`;
}

/**
 * What the creator earned this cycle, and where the money stands.
 *
 * ⚠️ **This card used to sit on the supporter's Badges tab**, where it answered a
 * question that page's user was not asking: the account holder's takings as a creator,
 * beside the money they give. Creator Settings is the surface for a person acting as a
 * creator, so it lives here now.
 */
function EarningsSection() {
	/**
	 * 🚨 **Zero earnings and a failed read are different answers.** This card used to hide for
	 * both, so a creator whose earnings read failed saw an empty tab and no way to ask again.
	 */
	const resource = useResource<CreatorEarnings>(
		"creator-earnings",
		async () => {
			const res = await client.api.subscriptions.earnings.$get();
			if (!res.ok) throw new Error("Could not load your earnings.");
			return (await res.json()) as CreatorEarnings;
		},
		"Could not load your earnings.",
	);
	const earnings = resource.data;

	if (resource.firstLoad) {
		return (
			<div className="card bg-base-200">
				<div className="card-body">
					<h3 className="card-title text-lg">Your Creator Earnings</h3>
					<p className="text-sm text-base-content/50">Reading this cycle's earnings…</p>
				</div>
			</div>
		);
	}
	if (resource.error || !earnings) {
		return (
			<div className="card bg-base-200">
				<div className="card-body">
					<h3 className="card-title text-lg">Your Creator Earnings</h3>
					<RequestFailure
						message={resource.error ?? "Could not load your earnings."}
						onRetry={resource.reload}
						className=""
					/>
				</div>
			</div>
		);
	}
	if (Number(earnings.total) <= 0) {
		return (
			<div className="card bg-base-200">
				<div className="card-body">
					<h3 className="card-title text-lg">Your Creator Earnings</h3>
					<p className="text-sm text-base-content/60">Nothing has been earned this cycle yet.</p>
				</div>
			</div>
		);
	}

	return (
		<div className="card bg-base-200">
			<div className="card-body">
				<h3 className="card-title text-lg">Your Creator Earnings</h3>
				<div className="grid grid-cols-2 md:grid-cols-4 gap-4">
					<div>
						<div className="text-xs text-base-content/50 uppercase">Pool income</div>
						<div className="text-xl font-bold text-success">{money(earnings.poolTotal)}</div>
					</div>
					<div>
						<div className="text-xs text-base-content/50 uppercase">Badge income</div>
						<div className="text-xl font-bold text-success">{money(earnings.badgeTotal)}</div>
					</div>
					<div>
						<div className="text-xs text-base-content/50 uppercase">Total</div>
						<div className="text-xl font-bold">{money(earnings.total)}</div>
					</div>
					<div>
						<div className="text-xs text-base-content/50 uppercase">Supporters</div>
						<div className="text-xl font-bold">{earnings.subscriberCount}</div>
					</div>
				</div>
				{/* The transfer split — settled money still waiting out its hold, beside
						what has already moved into the connected account. */}
				<div className="grid grid-cols-2 md:grid-cols-4 gap-4 mt-4">
					<div>
						<div className="text-xs text-base-content/50 uppercase">Held</div>
						<div className="text-xl font-bold">{money(earnings.heldTotal)}</div>
					</div>
					<div>
						<div className="text-xs text-base-content/50 uppercase">Transferred</div>
						<div className="text-xl font-bold">{money(earnings.transferredTotal)}</div>
					</div>
					<div>
						<div className="text-xs text-base-content/50 uppercase">Recovered</div>
						<div className="text-xl font-bold">{money(earnings.nettedTotal)}</div>
					</div>
					<div>
						<div className="text-xs text-base-content/50 uppercase">Still Recovering</div>
						<div className="text-xl font-bold">{money(earnings.nettingOpenTotal)}</div>
					</div>
				</div>
				{earnings.cycle && (
					<p className="text-xs text-base-content/50 mt-2">
						<EarningsBasis earnings={earnings} />
					</p>
				)}
			</div>
		</div>
	);
}

type StudioSettingsTab = "general" | "earnings" | "communications" | "atproto" | "collabs";

const STUDIO_TABS: { id: StudioSettingsTab; label: string }[] = [
	{ id: "general", label: "General" },
	{ id: "earnings", label: "Earnings" },
	{ id: "communications", label: "Communications" },
	{ id: "atproto", label: "ATProto" },
	{ id: "collabs", label: "Collabs" },
];

function isStudioSettingsTab(value: string | null): value is StudioSettingsTab {
	return STUDIO_TABS.some((tab) => tab.id === value);
}

/**
 * The Creator Settings section list, registered in the sidebar rather than drawn as a
 * second horizontal nav over the page — the same rule the account settings page follows.
 * The Studio layout owns the divider and the scroll region; this page owns only the rows.
 */
function StudioSettingsSidebar({
	active,
	onSelect,
	pending,
}: {
	active: StudioSettingsTab;
	onSelect: (id: StudioSettingsTab) => void;
	/** Collaboration invitations waiting, shown on the tab before it is opened. */
	pending: number;
}) {
	return (
		<div
			role="tablist"
			aria-label="Creator settings sections"
			aria-orientation="vertical"
			className="flex flex-col gap-0.5"
		>
			{STUDIO_TABS.map((tab) => (
				<button
					key={tab.id}
					type="button"
					role="tab"
					aria-selected={active === tab.id}
					className={sidebarRowClass(active === tab.id)}
					onClick={() => onSelect(tab.id)}
				>
					{tab.label}
					{tab.id === "collabs" && pending > 0 && (
						<span className="badge badge-primary badge-sm ml-2">{pending}</span>
					)}
				</button>
			))}
		</div>
	);
}

export default function StudioSettingsPage() {
	const { setPageContent } = useSidebar();
	const inbox = useCollaborationsInbox();
	const [searchParams, setSearchParams] = useSearchParams();
	const tabParam = searchParams.get("tab");
	const publishingOutcome = searchParams.get("publishing");
	// A return from the publishing-permission flow lands on the tab that carries its
	// outcome, not on General. The outcome stays in the URL for the section to read.
	const activeTab: StudioSettingsTab = publishingOutcome
		? "atproto"
		: isStudioSettingsTab(tabParam)
			? tabParam
			: "general";

	// The same visited-tab rule the account settings page uses: a tab stays mounted so a
	// switch does not re-run its loads and reflow the page.
	const [visitedTabs, setVisitedTabs] = useState<Set<StudioSettingsTab>>(
		() => new Set([activeTab]),
	);
	useEffect(() => {
		setVisitedTabs((prev) => (prev.has(activeTab) ? prev : new Set([...prev, activeTab])));
	}, [activeTab]);

	const selectTab = useCallback(
		(id: StudioSettingsTab) => {
			setSearchParams(
				(prev) => {
					const next = new URLSearchParams(prev);
					next.set("tab", id);
					// The publishing outcome is the return leg's message, not a permanent
					// override of the tab list.
					next.delete("publishing");
					return next;
				},
				{ replace: true },
			);
		},
		[setSearchParams],
	);

	// The section list is the sidebar's middle content, the same slot the account settings
	// page uses. The layout owns the divider and the scroll region.
	useEffect(() => {
		setPageContent(
			<StudioSettingsSidebar active={activeTab} onSelect={selectTab} pending={inbox.pending} />,
		);
		return () => setPageContent(null);
	}, [activeTab, selectTab, setPageContent, inbox.pending]);

	return (
		<div className="max-w-3xl mx-auto px-4 py-8">
			<h1 className="text-2xl font-bold mb-2">Creator Settings</h1>
			<p className="text-sm text-base-content/50 mb-6">
				What you earn as a creator, what Anthers emails you about, your ATProto connection, and the
				collaborations you share. Account settings (profile, email, identity) live on your Anthers
				account, and the Badge ladder is on your profile.
			</p>

			{visitedTabs.has("general") && (
				<div hidden={activeTab !== "general"} className="flex flex-col gap-6">
					<SignedInAccountCard />
					<DiscordCard />
				</div>
			)}

			{visitedTabs.has("earnings") && (
				<div hidden={activeTab !== "earnings"}>
					<EarningsSection />
				</div>
			)}

			{visitedTabs.has("communications") && (
				<div hidden={activeTab !== "communications"}>
					<CommunicationsSection />
				</div>
			)}

			{visitedTabs.has("atproto") && (
				<div hidden={activeTab !== "atproto"}>
					<AtmospherePublishingSection />
				</div>
			)}

			{visitedTabs.has("collabs") && (
				<div hidden={activeTab !== "collabs"}>
					<CollaborationsInbox inbox={inbox} />
				</div>
			)}
		</div>
	);
}
