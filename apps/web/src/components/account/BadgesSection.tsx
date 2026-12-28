// SPDX-License-Identifier: Apache-2.0

/*
 * The Badges settings tab — one collection, from Anthers and from every creator backed.
 *
 * The page is three surfaces in order: the grid of every Badge the account carries, with
 * Anthers' own support and the next charge lead, with the change flow and billing actions;
 * the creator Badges follow as a compact list, and one rolling five-month row shows what the
 * whole collection costs. A window with no charge at all is one empty line, not five zeroes.
 *
 * ⭐ **The two ladders are one collection** (Parker, 2026-11-12). The Anthers Badge and the
 * creator Badges were two cards with two mental models; the grid puts them in one order and
 * the details section renders Anthers' ladder through the same card shape a creator's
 * ladder uses. Anthers' own slot is special because it carries the subscription, not because
 * it is a different kind of Badge.
 *
 * ⭐ **The five-month row is where the prorate discount becomes legible.** A Badge bought
 * mid-month is charged in full that day and carries a day-exact reduction against the next
 * renewal, so the next month is cheaper and the one after returns to the rung's price. The
 * row shows paid months in green and estimated months outlined, and names a reduction under
 * the month it discounts.
 *
 * The Time Pool accounting that used to share this page's cycle card moved to the support
 * page's Time & Activity, leaving this page the support relationship and its charges.
 * (2026-11-12). Badges are the standing relationship and its charges; the pool is time.
 */

import { currentCycleKey, cycleStart } from "@anthers/shared/billing-cycle";
// The narrower `Badge` (Anthers' own four, no "free") is what `AnthersBadgeMark` keys on —
// both types carry the name, and the disambiguation keeps the cast honest.
import type { Badge as IssuerBadge } from "@anthers/shared/constants";
import {
	stickerBudgetFor,
	storageReserveFor,
	supportLineFor,
	timePoolByTimeFor,
} from "@anthers/shared/constants";
import { FREE_PUBLIC_ACCESS_HOURS } from "@anthers/shared/public-access";
import { AnthersBadgeMark } from "@anthers/web-shared/economics";
import { CreatorBadgeMark } from "@anthers/web-shared/economics/CreatorBadgeMark";
import { profileUrl } from "@anthers/web-shared/profile";
import { Link, useSearchParams } from "@anthers/web-shared/router";
import { apiBaseUrl, client } from "@anthers/web-shared/rpc";
import type {
	Account,
	AccountResponse,
	Badge,
	BadgeHolding,
	BadgeHoldingsResponse,
	BadgeMonthCharge,
	BadgeMonthsResponse,
	BadgeView,
	CreatorBadge,
	CreatorBadgeListResponse,
} from "@anthers/web-shared/types";
import InfoTip from "@anthers/web-shared/ui/InfoTip";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAnthersLadder } from "../../lib/anthers-ladder";

/* ------------------------------------------------------------------ */
/*  Formatting helpers                                                 */
/* ------------------------------------------------------------------ */

function fmt(n: number | string): string {
	return `$${Number(n).toFixed(2)}`;
}

function monthLabel(cycle: string): string {
	return cycleStart(cycle).toLocaleString("default", {
		month: "long",
		year: "numeric",
		timeZone: "UTC",
	});
}

function shortMonth(cycle: string): string {
	return cycleStart(cycle).toLocaleString("default", { month: "short", timeZone: "UTC" });
}

function shortYear(cycle: string): string {
	return cycleStart(cycle).toLocaleString("default", { year: "numeric", timeZone: "UTC" });
}

function nameOf(holding: BadgeHolding): string {
	return holding.creator.displayName || holding.creator.handle || "A creator";
}

/** Fetch a subscriptions GET endpoint that carries query params (raw, credentialed). */
async function getJson<T>(path: string): Promise<T> {
	const res = await fetch(`${apiBaseUrl()}/api/subscriptions/${path}`, { credentials: "include" });
	if (!res.ok) throw new Error(`Request failed: ${path}`);
	return (await res.json()) as T;
}

/** The part of a response these helpers read, satisfied by both fetch and Hono's client. */
type AccountResponseShape = { ok: boolean; json(): Promise<unknown> };

/**
 * The server's refusal, when it sent one, in the words the account will read.
 *
 * These routes answer 400 for a state the caller no longer has and 503 when payments are
 * unconfigured. Parsing that message is what keeps a refusal specific; a status alone
 * would collapse both into “Failed to cancel.”
 */
async function refusalMessage(res: AccountResponseShape, fallback: string): Promise<string> {
	try {
		const body = (await res.json()) as { error?: unknown };
		return typeof body.error === "string" && body.error.trim() ? body.error : fallback;
	} catch {
		return fallback;
	}
}

/** A mutation succeeded only when its body carries the account it changed. */
async function accountFrom(res: AccountResponseShape): Promise<Account | null> {
	try {
		const body = (await res.json()) as { account?: Account };
		return body.account ?? null;
	} catch {
		return null;
	}
}

/* ------------------------------------------------------------------ */
/*  One rung card in the change flow, borrowed from the creator page   */
/* ------------------------------------------------------------------ */

function BadgeDetailCard({
	mark,
	label,
	threshold,
	description,
	current,
}: {
	mark: ReactNode;
	label: string;
	threshold: number | string;
	description: string | null;
	current: boolean;
}) {
	return (
		<article
			className={`relative flex h-full flex-col rounded-2xl border bg-base-200 p-4 ${
				current ? "border-success/60" : "border-base-content/10"
			}`}
		>
			{current && (
				<>
					<span
						aria-hidden="true"
						className="pointer-events-none absolute -inset-1.5 rounded-[1.15rem] ring-2 ring-success/40"
					/>
					<span className="absolute -top-3 left-1/2 z-10 -translate-x-1/2 whitespace-nowrap rounded-full bg-success px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-success-content shadow">
						Current Badge
					</span>
				</>
			)}
			<div className="flex items-center gap-4">
				{mark}
				<div className="min-w-0 flex-1">
					<h3 className="text-xl font-bold leading-tight">{label}</h3>
					<p className="mt-1 text-2xl font-semibold leading-none">
						{fmt(threshold)}
						<span className="ml-0.5 text-sm font-normal text-base-content/70">/mo</span>
					</p>
				</div>
			</div>
			{description && (
				<p className="my-4 whitespace-pre-line border-y border-base-300/60 py-3 text-sm text-base-content/70">
					{description}
				</p>
			)}
		</article>
	);
}

/* ------------------------------------------------------------------ */
/*  Page Component                                                     */
/* ------------------------------------------------------------------ */

export default function BadgesSection() {
	const [searchParams, setSearchParams] = useSearchParams();

	// The seeded ladder, for what the Anthers details quote: the rungs strip and the
	// InfoTip's claim about what a Badge to Anthers funds. The constants stand in until
	// the fetch lands.
	const { rungs: anthersRungs, publicAccessPrice } = useAnthersLadder();

	// Account + Badge
	const [account, setAccount] = useState<Account | null>(null);
	const [badge, setBadge] = useState<Badge>("free");
	const [badgeView, setBadgeView] = useState<BadgeView | null>(null);

	// The collection, the ladders behind its marks, and the rolling charge row.
	const [holdings, setHoldings] = useState<BadgeHolding[] | null>(null);
	const [ladders, setLadders] = useState<Map<string, CreatorBadge[]>>(new Map());
	const [months, setMonths] = useState<BadgeMonthCharge[] | null>(null);
	const [monthsError, setMonthsError] = useState(false);

	// UI state
	const [loading, setLoading] = useState(true);
	const [actionLoading, setActionLoading] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const [success, setSuccess] = useState<string | null>(null);
	/** A checkout return that the account cannot yet confirm; not a success, so not painted green. */
	const [checkoutNotice, setCheckoutNotice] = useState<string | null>(null);

	/**
	 * A checkout return is evidence that a payment was attempted, not that it landed.
	 *
	 * The parameter is captured once and removed from the address bar, so a reload cannot
	 * repeat the notice, and the success message waits for the account read to show a paid
	 * Badge on this visit. The webhook can trail the redirect, so one re-read a couple of
	 * seconds later is what separates "received" from "still clearing".
	 */
	const [checkoutReturn] = useState(() => searchParams.has("session_id"));
	const badgeRef = useRef<Badge>("free");
	badgeRef.current = badge;

	// ── Data fetching ──

	const fetchAccount = useCallback(async (): Promise<Badge | null> => {
		try {
			const meRes = await client.api.subscriptions.me.$get();
			if (!meRes.ok) {
				setError(await refusalMessage(meRes, "Failed to load your account."));
				return null;
			}
			const me = (await meRes.json()) as AccountResponse;
			if (!me.account || !me.badge || !me.badgeView) {
				setError("Failed to load your account.");
				return null;
			}
			setAccount(me.account);
			setBadge(me.badge);
			setBadgeView(me.badgeView);
			return me.badge;
		} catch {
			setError("Failed to load your account.");
			return null;
		} finally {
			setLoading(false);
		}
	}, []);

	const fetchHoldings = useCallback(async () => {
		try {
			const data = await getJson<BadgeHoldingsResponse>("my-badges");
			setHoldings(data.badges);

			// Each held creator's ladder, so the tile can draw the rung's position and the
			// details section can show the whole ladder rather than the held rung alone.
			const handles = data.badges
				.filter((holding) => !holding.isAnthers && holding.creator.handle)
				.map((holding) => holding.creator.handle);
			const ladderResults = await Promise.allSettled(
				handles.map(async (handle) => ({
					handle,
					badges: (
						await getJson<CreatorBadgeListResponse>(`badges?creator=${encodeURIComponent(handle)}`)
					).badges,
				})),
			);
			const next = new Map<string, CreatorBadge[]>();
			for (const result of ladderResults) {
				if (result.status === "fulfilled") next.set(result.value.handle, result.value.badges);
			}
			setLadders(next);
		} catch {
			setError("Failed to load the Badges you carry.");
		}
	}, []);

	const fetchMonths = useCallback(async () => {
		setMonthsError(false);
		try {
			setMonths((await getJson<BadgeMonthsResponse>("badge-months")).months);
		} catch {
			setMonthsError(true);
		}
	}, []);

	useEffect(() => {
		fetchAccount();
		fetchHoldings();
		fetchMonths();
	}, [fetchAccount, fetchHoldings, fetchMonths]);

	useEffect(() => {
		if (!searchParams.has("session_id")) return;
		setSearchParams(
			(prev) => {
				const next = new URLSearchParams(prev);
				next.delete("session_id");
				return next;
			},
			{ replace: true },
		);
	}, [searchParams, setSearchParams]);

	useEffect(() => {
		if (!checkoutReturn || loading) return;
		let canceled = false;
		let timer: ReturnType<typeof setTimeout> | undefined;

		const confirm = async () => {
			// The first read already shows the payment when the webhook beat the redirect.
			if (badgeRef.current !== "free") {
				setSuccess("Payment received! Your account is updated.");
				return;
			}
			// Otherwise give the webhook a moment, then ask the server again. The parameter's
			// presence never decides this message; the account's own answer does.
			timer = setTimeout(() => {
				void (async () => {
					const refreshed = await fetchAccount();
					await Promise.all([fetchHoldings(), fetchMonths()]);
					if (canceled) return;
					if (refreshed === null) {
						setCheckoutNotice(
							"We couldn't check your account just now. Reload this page to see whether the payment landed.",
						);
					} else if (refreshed !== "free") {
						setSuccess("Payment received! Your account is updated.");
					} else {
						setCheckoutNotice(
							"We haven't seen the payment clear yet. If you paid just now, give it a moment and reload this page.",
						);
					}
				})();
			}, 2000);
		};

		void confirm();
		return () => {
			canceled = true;
			if (timer) clearTimeout(timer);
		};
	}, [checkoutReturn, loading, fetchAccount, fetchHoldings, fetchMonths]);

	// ── Derived rows ──

	/** Every held creator Badge, strongest first; the Anthers slot is rendered separately. */
	const creatorBadges = useMemo(() => {
		const rows = (holdings ?? []).filter((holding) => !holding.isAnthers && holding.creator.handle);
		return [...rows].sort((a, b) => {
			const byAmount = Number(b.threshold) - Number(a.threshold);
			if (byAmount !== 0) return byAmount;
			return nameOf(a).localeCompare(nameOf(b));
		});
	}, [holdings]);

	/** The creator Badges' monthly total, from the holdings' own thresholds. */
	const creatorMonthly = creatorBadges.reduce((sum, holding) => sum + Number(holding.threshold), 0);
	const isPaid = badge !== "free";
	const isCanceling = account ? !!account.canceledAt : false;

	// ── Account actions ──

	const refreshAfterAction = useCallback(() => {
		void fetchAccount();
		void fetchHoldings();
		void fetchMonths();
	}, [fetchAccount, fetchHoldings, fetchMonths]);

	const retryLoads = () => {
		setError(null);
		refreshAfterAction();
	};

	const retryInitialLoad = () => {
		setLoading(true);
		setError(null);
		void fetchAccount();
		void fetchHoldings();
		void fetchMonths();
	};

	const beginAction = (name: string) => {
		setActionLoading(name);
		setError(null);
		setActionError(null);
		setSuccess(null);
	};

	const handleCancel = async () => {
		beginAction("cancel");
		try {
			const res = await client.api.subscriptions.cancel.$post();
			if (!res.ok) {
				setActionError(await refusalMessage(res, "Failed to cancel."));
				return;
			}
			const updated = await accountFrom(res);
			if (!updated) {
				setActionError("Failed to cancel.");
				return;
			}
			setAccount(updated);
			setSuccess(
				"Your support for Anthers will revert to Free at the end of the current billing period.",
			);
			refreshAfterAction();
		} catch {
			setActionError("Failed to cancel.");
		} finally {
			setActionLoading(null);
		}
	};

	const handleResume = async () => {
		beginAction("resume");
		try {
			const res = await client.api.subscriptions.resume.$post();
			if (!res.ok) {
				setActionError(await refusalMessage(res, "Failed to resume."));
				return;
			}
			const updated = await accountFrom(res);
			if (!updated) {
				setActionError("Failed to resume.");
				return;
			}
			setAccount(updated);
			setSuccess("Subscription renewal resumed.");
			refreshAfterAction();
		} catch {
			setActionError("Failed to resume.");
		} finally {
			setActionLoading(null);
		}
	};

	const handleBillingPortal = async () => {
		beginAction("portal");
		try {
			const res = await client.api.subscriptions["billing-portal"].$post();
			if (!res.ok) {
				setActionError(await refusalMessage(res, "Failed to open billing portal."));
				return;
			}
			window.location.href = ((await res.json()) as { portalUrl: string }).portalUrl;
		} catch {
			setActionError("Failed to open billing portal.");
		} finally {
			setActionLoading(null);
		}
	};

	/* ---- Render ---- */

	if (loading)
		return (
			<div className="flex justify-center py-16">
				<span className="loading loading-spinner loading-lg" />
			</div>
		);

	if (!account || !badgeView)
		return (
			<div className="max-w-2xl mx-auto py-8 text-center">
				<h2 className="text-xl font-bold mb-4">Account unavailable</h2>
				<p className="mb-4">{error ?? "We couldn't load your account. Please try again."}</p>
				<button type="button" className="btn btn-primary" onClick={retryInitialLoad}>
					Try Again
				</button>
			</div>
		);

	return (
		<section aria-labelledby="badges-section-heading" className="mb-10">
			<div className="mb-4">
				<h2 id="badges-section-heading" className="text-xl font-bold">
					Badges
				</h2>
				<p className="text-sm text-base-content/70">
					Every Badge you carry, from Anthers and from the creators you back.
				</p>
			</div>
			{error && (
				<div role="alert" className="alert alert-error mb-4">
					<span>{error}</span>
					<button type="button" className="btn btn-ghost btn-sm" onClick={retryLoads}>
						Retry
					</button>
				</div>
			)}
			{success && (
				<div className="alert alert-success mb-4">
					<span>{success}</span>
				</div>
			)}
			{checkoutNotice && (
				<div className="alert alert-info mb-4">
					<span>{checkoutNotice}</span>
				</div>
			)}

			{/* Current support, the next charge and the actions lead. */}
			<div className="card bg-base-200/60 shadow-xl p-5 mb-6">
				<AnthersBadgeDetails
					account={account}
					badge={badge}
					badgeView={badgeView}
					anthersRungs={anthersRungs}
					publicAccessPrice={publicAccessPrice}
					isPaid={isPaid}
					isCanceling={isCanceling}
					actionLoading={actionLoading}
					actionError={actionError}
					onBillingPortal={handleBillingPortal}
					onCancel={handleCancel}
					onResume={handleResume}
					creatorMonthly={creatorMonthly}
				/>
			</div>

			<div className="card bg-base-200/60 shadow-xl p-5 mb-6">
				<div className="flex flex-wrap items-baseline justify-between gap-2">
					<h3 className="text-lg font-bold">Creators You Support</h3>
					<span className="text-xs text-base-content/70">
						{creatorBadges.length} Badge{creatorBadges.length === 1 ? "" : "s"}
					</span>
				</div>
				<p className="mt-1 text-sm text-base-content/70">
					The Badges you hold from other creators. Changing one happens on the creator's page.
				</p>
				{creatorBadges.length === 0 ? (
					<p className="mt-4 text-sm text-base-content/70">
						You don't support any creators with a Badge yet. A creator's page lists the rungs they
						offer.
					</p>
				) : (
					<ul className="mt-3 divide-y divide-base-300">
						{creatorBadges.map((holding) => {
							const ladder = ladders.get(holding.creator.handle) ?? [];
							const index = Math.max(
								0,
								ladder.findIndex((rung) => rung.id === holding.id),
							);
							return (
								<li key={holding.id} className="flex items-center gap-3 py-3">
									<CreatorBadgeMark
										badgeId={holding.id}
										index={index}
										label={`${holding.label} badge`}
										art={holding}
										owners={holding.owners}
										size="h-10 w-10"
									/>
									<div className="min-w-0 flex-1">
										<p className="truncate font-medium">{nameOf(holding)}</p>
										<p className="truncate text-xs text-base-content/70">
											{holding.label} · {fmt(holding.threshold)}/mo
										</p>
									</div>
									<Link
										to={`${profileUrl(holding.creator.handle)}?tab=badges`}
										className="btn btn-ghost btn-sm"
									>
										Change
									</Link>
								</li>
							);
						})}
					</ul>
				)}
			</div>

			<div className="card bg-base-200/60 shadow-xl p-5">
				<h3 className="text-lg font-bold">Monthly Charges</h3>
				<p className="mt-1 text-sm text-base-content/70">
					Every Badge combined, two months back and two ahead.
				</p>

				{monthsError ? (
					<p className="mt-4 text-sm text-base-content/70">
						The charge record could not load; your Badges above are unaffected.
					</p>
				) : months === null ? (
					<p className="mt-4 text-sm text-base-content/70">Loading the charge record…</p>
				) : !months.some((month) => month.badges.length > 0) ? (
					<p className="mt-4 text-sm text-base-content/70">No charges in the last five months.</p>
				) : (
					<>
						<div className="mt-4 grid grid-cols-3 gap-2 sm:grid-cols-5">
							{months.map((month) => {
								const current = month.cycle === currentCycleKey();
								const noCharge = month.badges.length === 0;
								return (
									<div
										key={month.cycle}
										aria-current={current ? "true" : undefined}
										title={`${monthLabel(month.cycle)}: ${
											noCharge
												? "no charge"
												: `${fmt(month.total)}, ${month.state === "paid" ? "paid" : "estimated"}${
														Number(month.reduction) > 0
															? `, including ${fmt(month.reduction)} prorate credit`
															: ""
													}`
										}`}
										className={`rounded-xl border p-2 text-center ${
											current
												? "border-primary/50 bg-primary/5"
												: "border-base-content/10 bg-base-100/40"
										}`}
									>
										<p className="text-xs font-medium text-base-content/70">
											{shortMonth(month.cycle)}
										</p>
										<p className="text-[10px] text-base-content/70">{shortYear(month.cycle)}</p>
										<p
											className={`mt-1 text-lg font-semibold tabular-nums ${
												noCharge
													? "text-base-content/70"
													: month.state === "paid"
														? "text-success"
														: "text-primary"
											}`}
										>
											{noCharge ? "—" : fmt(month.total)}
										</p>
										<span
											className={`badge badge-sm mt-1 ${
												noCharge
													? "badge-ghost text-base-content/70"
													: month.state === "paid"
														? "badge-success"
														: "badge-outline"
											}`}
										>
											{noCharge ? "No charge" : month.state === "paid" ? "Paid" : "Estimated"}
										</span>
										{Number(month.reduction) > 0 && (
											<p className="mt-1 text-[10px] text-success">
												−{fmt(month.reduction)} prorate
											</p>
										)}
										{current && (
											<p className="mt-1 text-[10px] font-medium text-primary">This month</p>
										)}
									</div>
								);
							})}
						</div>
						<div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-base-content/70">
							<span>
								<span className="mr-1 inline-block h-2 w-2 rounded-full bg-success align-middle" />
								Paid is money already charged.
							</span>
							<span>
								<span className="mr-1 inline-block h-2 w-2 rounded-full border border-base-content/40 align-middle" />
								Estimated comes from your standing Badges.
							</span>
							<span>A prorate credit is the days before a Badge started.</span>
						</div>
					</>
				)}
			</div>
		</section>
	);
}

/* ------------------------------------------------------------------ */
/*  Anthers' own details                                               */
/* ------------------------------------------------------------------ */

function AnthersBadgeDetails({
	account,
	badge,
	badgeView,
	anthersRungs,
	publicAccessPrice,
	isPaid,
	isCanceling,
	actionLoading,
	actionError,
	onBillingPortal,
	onCancel,
	onResume,
	creatorMonthly,
}: {
	account: Account;
	creatorMonthly: number;
	badge: Badge;
	badgeView: BadgeView;
	anthersRungs: { name: string; label: string; threshold: number; description: string }[];
	publicAccessPrice: number;
	isPaid: boolean;
	isCanceling: boolean;
	actionLoading: string | null;
	actionError: string | null;
	onBillingPortal: () => void;
	onCancel: () => void;
	onResume: () => void;
}) {
	const currentRung = anthersRungs.find((rung) => rung.name === badge);
	// The hover breakdown has to describe the amount this account actually gives, not the
	// bottom rung's. Free has no amount of its own, so the bottom rung stands in as the
	// illustration of what a first Badge buys.
	const splitBase = badgeView.price > 0 ? badgeView.price : publicAccessPrice;

	return (
		<div>
			<div className="flex flex-wrap items-baseline justify-between gap-2 mb-3">
				<div>
					<p className="text-sm text-base-content/70">
						{isPaid ? (
							<>
								You give Anthers <strong>{fmt(badgeView.price)}/mo</strong> as{" "}
								{currentRung?.label ?? badgeView.name}.
								{isCanceling && <span className="text-error"> Reverts to Free at period end.</span>}
							</>
						) : (
							<>
								You're on <strong>Free</strong> at {fmt(badgeView.price)}/mo. A Badge changes how
								much of what you give Anthers funds the Time Pool and the programs.
							</>
						)}
						{creatorMonthly > 0 && <> The creator Badges you hold add {fmt(creatorMonthly)}/mo.</>}
					</p>
					<p className="mt-1 text-xs text-base-content/70">
						Next charge: {fmt(badgeView.price + creatorMonthly)}/mo
						{account.currentPeriodEnd
							? ` on ${new Date(account.currentPeriodEnd).toLocaleDateString("en-US", {
									month: "long",
									day: "numeric",
									year: "numeric",
								})}`
							: " on the 1st"}
						.
					</p>
				</div>
				<div className="flex flex-wrap items-center gap-2">
					{isCanceling ? (
						<button
							type="button"
							className={`btn btn-success btn-sm ${actionLoading === "resume" ? "btn-disabled" : ""}`}
							onClick={onResume}
							disabled={!!actionLoading}
						>
							{actionLoading === "resume" ? "Resuming…" : "Resume supporting"}
						</button>
					) : isPaid ? (
						<button
							type="button"
							className={`btn btn-outline btn-error btn-sm ${actionLoading === "cancel" ? "btn-disabled" : ""}`}
							onClick={onCancel}
							disabled={!!actionLoading}
						>
							{actionLoading === "cancel" ? "Stopping…" : "Stop supporting"}
						</button>
					) : null}
					{isPaid && (
						<button
							type="button"
							className={`btn btn-neutral btn-sm ${actionLoading === "portal" ? "btn-disabled" : ""}`}
							onClick={onBillingPortal}
							disabled={!!actionLoading}
						>
							{actionLoading === "portal" ? "Opening…" : "Billing Portal"}
						</button>
					)}
					<Link to="/signup" className="btn btn-primary btn-sm">
						{isPaid ? "Adjust support" : "Support Anthers"}
					</Link>
				</div>
			</div>

			{actionError && (
				<p role="alert" className="mb-3 text-sm text-error">
					{actionError}
				</p>
			)}

			<div
				className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-x-4 gap-y-8 px-1.5 py-2"
				data-testid="badge-grid"
			>
				{anthersRungs.map((rung) => (
					<BadgeDetailCard
						key={rung.name}
						current={rung.name === badge}
						label={rung.label}
						threshold={rung.threshold}
						description={[
							rung.description,
							`Time Pool ${fmt(timePoolByTimeFor(rung.threshold))} · Stickers ${fmt(
								stickerBudgetFor(rung.threshold),
							)} · Storage ${fmt(storageReserveFor(rung.threshold))} · Anthers ${fmt(
								supportLineFor(rung.threshold),
							)}`,
						]
							.filter(Boolean)
							.join("\n")}
						mark={
							<AnthersBadgeMark
								badge={rung.name as IssuerBadge}
								lit={rung.name === badge}
								size="h-16 w-16"
							/>
						}
					/>
				))}
			</div>

			<div className="mt-4 grid grid-cols-2 md:grid-cols-3 gap-4 border-t border-base-content/10 pt-4">
				<div>
					<div className="text-xs text-base-content/70 uppercase">Time Pool</div>
					<div className="text-lg font-bold text-success">{fmt(badgeView.timePool)}</div>
					<div className="text-[11px] text-base-content/70">to creators, by time</div>
				</div>
				<div>
					<div className="text-xs text-base-content/70 uppercase">
						Supports Anthers
						<InfoTip
							text={`What you give Anthers is split into named lines that add up to it: the Time Pool ($${timePoolByTimeFor(splitBase).toFixed(2)}, to creators by time), your Sticker budget ($${stickerBudgetFor(splitBase).toFixed(2)}, to creators you choose yourself, and paid out by time if you leave it unspent), your storage allowance ($${storageReserveFor(splitBase).toFixed(2)}, reserved at cost and poured into Anthers Support if you don't use it), and Anthers Support ($${supportLineFor(splitBase).toFixed(2)}, which funds the charitable programs, free access included). Card processing and, where Stripe Tax calculates sales tax, its 0.5% tax-calculation fee are inside the price. Downloads are unlimited and cost nothing, and $${publicAccessPrice} a month lifts the ${FREE_PUBLIC_ACCESS_HOURS}-hour monthly limit on Public Access.`}
						/>
					</div>
					<div className="text-lg font-bold">{fmt(badgeView.supportsAnthers)}</div>
					<div className="text-[11px] text-base-content/70">free access &amp; programs</div>
				</div>
				<div>
					<div className="text-xs text-base-content/70 uppercase">Public Access</div>
					<div className="text-lg font-bold">
						{badgeView.price >= publicAccessPrice
							? "Unlimited"
							: `${FREE_PUBLIC_ACCESS_HOURS} hrs/mo`}
					</div>
					<div className="text-[11px] text-base-content/70">
						downloads always free, with no allowance and no per-GiB charge
					</div>
				</div>
			</div>
		</div>
	);
}
