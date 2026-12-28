// SPDX-License-Identifier: Apache-2.0
/**
 * Creator Payments — the money surface: the payout flow from the account's own Stripe state
 * through the money available, pending and awaiting transfer to the deliberate hold, then one
 * Earnings section whose scope and grain choose the window and the chart, in one tab.
 *
 * 🚨 **This page is the destination of `STRIPE_RETURN_PATHS.connectReturn` and
 * `connectRefresh`, so the `stripe` parameter it reads is a contract with the API rather
 * than a local detail.** Moving this page to a different path, or changing which value of
 * `stripe` it answers to, breaks the end of Connect onboarding in the one place no test of
 * ours makes a request: the return URL is navigated by the creator's browser, not by us.
 * `packages/shared/src/redirect-paths.ts` carries the values; the e2e walk
 * (`stripe-return-paths.authed.e2e.ts`) asserts this page answers them. The scope and grain
 * controls write `scope` and `grain` beside whatever else the address already carries, so
 * `stripe` survives them.
 *
 * ⚠️ **Everything Stripe-shaped here is a read, never a verdict.** `payoutStanding` in the
 * API stays the only authority on whether a creator can be paid; what this page renders is
 * Stripe's own account state so a creator can see what Stripe wants and why a hold is a
 * hold. Anthers adds no predicate beside it.
 */

import { lazy, type ReactNode, Suspense, useState } from "react";
import { BreakdownControl } from "../components/economics/BreakdownControl";
import { CycleWorkBreakdown } from "../components/economics/CycleWorkBreakdown";
import { EarningsSummary } from "../components/economics/EarningsSummary";
import {
	defaultGrainFor,
	grainName,
	isZeroMoney,
	scopeName,
	scopeReadingLabel,
} from "../components/economics/earnings-format";
import { LifetimeEarnings } from "../components/economics/LifetimeEarnings";
import InfoTip from "../components/ui/InfoTip";
import { RequestFailure, useResource } from "../lib/request-state";
import { useSearchParams } from "../lib/router";
import { client } from "../lib/rpc";

// recharts is the heaviest dependency on the creator side; the chart chunk is fetched when the
// Earnings section renders with data, after the payout flow has already painted.
const CycleEarningsChart = lazy(() =>
	import("../components/economics/CycleEarningsChart").then((m) => ({
		default: m.CycleEarningsChart,
	})),
);

import type {
	CreatorEarnings,
	CreatorEarningsGrain,
	CreatorEarningsScope,
	StripeAccountStatus,
} from "../lib/types";

/**
 * The three setup states, derived from Stripe's own truth rather than from a query
 * parameter: `connected` renders the account view, `pending` the waiting banner, and
 * `none` the start-here card. A refused onboarding is Stripe's to explain, and the
 * requirements list is where it does.
 *
 * Exported for its test; the derivation is the page's one piece of judgment and the
 * pending/incomplete distinction is the defect that earned it.
 */
export type SetupState = "none" | "pending" | "connected" | "incomplete";

export function deriveSetupState(d: StripeAccountStatus | null): SetupState {
	if (!d?.hasAccount) return "none";
	if (d.chargesEnabled && d.onboardingComplete) return "connected";
	// Stripe has the submission and has not yet finished deciding — the state the settings
	// card used to render as an offer to start over, which the creator had already done.
	if (d.onboardingComplete === false && d.chargesEnabled === false && d.detailsSubmitted) {
		return "pending";
	}
	return "incomplete";
}

/** Stripe's requirement keys, as the sentences they are for a creator. */
const REQUIREMENT_COPY: Record<string, string> = {
	external_account: "A bank account to pay you into",
	"tos_acceptance.date": "Agreement to Stripe's terms",
	"tos_acceptance.ip": "Agreement to Stripe's terms",
	"representative.first_name": "The account representative's first name",
	"representative.last_name": "The account representative's last name",
	"individual.first_name": "Your first name",
	"individual.last_name": "Your last name",
	"individual.dob.day": "Your date of birth",
	"individual.dob.month": "Your date of birth",
	"individual.dob.year": "Your date of birth",
	"individual.address.line1": "Your address",
	"individual.address.city": "Your city",
	"individual.address.postal_code": "Your postal code",
	business_type: "Your business type",
	"business_profile.mcc": "What your business does (a category code)",
	"business_profile.url": "Your business's web address",
};

function requirementSentence(key: string): string {
	return REQUIREMENT_COPY[key] ?? `Stripe needs ${humanizeRequirement(key)}`;
}

function humanizeRequirement(key: string): string {
	return key
		.split(/[._]/)
		.filter((w) => w !== "individual" && w !== "representative")
		.join(" ");
}

/** The payout schedule, as the sentence a creator reads. Exported for its test. */
export function scheduleSentence(s: NonNullable<StripeAccountStatus["schedule"]>): string {
	if (!s) return "Not set";
	switch (s.interval) {
		case "manual":
			return "Manual. Money moves only when you choose to move it";
		case "daily":
			return `Daily, paid out automatically${s.delayDays ? ` ${s.delayDays} day${s.delayDays === 1 ? "" : "s"} after it arrives` : ""}`;
		case "weekly":
			return "Weekly, paid out automatically";
		case "monthly":
			return "Monthly, paid out automatically";
		default:
			return s.interval;
	}
}

/**
 * A cycle key as `YYYY-MM-01` is an optional anchor for an old link; anything else is ignored.
 *
 * ⚠️ **The page never writes this parameter itself.** The month selector is gone, and the
 * address is only rewritten with `scope` and `grain`; a `cycle` that is already in the address
 * is carried through untouched so a saved link keeps meaning what it meant when it was saved.
 */
const CYCLE_PARAM = /^\d{4}-(0[1-9]|1[0-2])-01$/;

/** Every scope the selector offers, in the order it offers them. */
const SCOPE_OPTIONS: readonly CreatorEarningsScope[] = ["cycle", "quarter", "year", "lifetime"];

/** Every grain the selector offers, whatever the scope is. */
const GRAIN_OPTIONS: readonly CreatorEarningsGrain[] = ["daily", "weekly", "monthly", "yearly"];

function isScope(value: string | null): value is CreatorEarningsScope {
	return value !== null && (SCOPE_OPTIONS as readonly string[]).includes(value);
}

function isGrain(value: string | null): value is CreatorEarningsGrain {
	return value !== null && (GRAIN_OPTIONS as readonly string[]).includes(value);
}

/**
 * The two cuts of the scope, in the same words the lifetime ledger uses.
 *
 * ⚠️ **By Source is the default because it is the picture every scope has**: the chart at the
 * chosen grain and the whole scope's four sources. By Work is the division the server sends
 * for the same scope, with only the presentation changing.
 */
const BREAKDOWN_OPTIONS = [
	{ value: "source", label: "By Source" },
	{ value: "work", label: "By Work" },
] as const;

type EarningsBreakdown = (typeof BREAKDOWN_OPTIONS)[number]["value"];

/** Stripe reports its balance in the currency's minor units; the formatter takes the major. */
function money(amount: number, currency: string): string {
	return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(amount);
}

/**
 * When Stripe next expects a pending currency to become available, as a creator reads it.
 *
 * ⚠️ **This is one date Stripe attached to a recent balance transaction, not a promise for
 * the whole pending amount.** The balance itself carries no date, so a missing or unreadable
 * one is said plainly rather than inferred from the payout schedule's delay.
 */
export function availabilitySentence(availableOn: string | null | undefined): string {
	const at = availableOn ? new Date(availableOn) : null;
	if (!at || Number.isNaN(at.getTime())) {
		return "Stripe has not provided an availability date.";
	}
	// Formatted in UTC: the timestamp is Stripe's own day boundary, not the reader's local one.
	const date = new Intl.DateTimeFormat("en-US", {
		timeZone: "UTC",
		month: "long",
		day: "numeric",
		year: "numeric",
	}).format(at);
	return `Next expected availability: ${date}.`;
}

/**
 * One Payout Flow card, in the shape every stage shares: title and explanation, the fact a
 * creator came for, then an action pinned to the bottom. The grid stretches the cards to one
 * height; `flex-1` keeps each card's action aligned without adding narration to fill space.
 */
function PayoutCard({
	title,
	explanation,
	children,
	footer,
}: {
	title: string;
	explanation: string;
	children: ReactNode;
	footer?: ReactNode;
}) {
	return (
		<div className="card h-full min-w-0 bg-base-200">
			<div className="card-body flex h-full flex-col gap-3 p-5">
				<div className="flex items-start justify-between gap-2">
					<h3 className="text-xs font-semibold uppercase tracking-wide text-base-content/70">
						{title}
					</h3>
					<InfoTip text={explanation} unclipped label={`About ${title}`} />
				</div>
				<div className="flex min-h-0 flex-1 flex-col gap-2">{children}</div>
				{footer && <div className="mt-auto pt-1">{footer}</div>}
			</div>
		</div>
	);
}

/** A labeled fact inside a Payout Flow card. */
function PayoutFact({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div className="grid grid-cols-[auto_1fr] gap-x-2 text-sm">
			<dt className="text-base-content/70">{label}</dt>
			<dd className="min-w-0 text-base-content/70">{children}</dd>
		</div>
	);
}

export default function PaymentsPage() {
	const [searchParams, setSearchParams] = useSearchParams();
	const stripeResult = searchParams.get("stripe");

	// The detail shape carries everything the tab renders; the base shape would leave
	// the requirements, schedule and balance blocks empty for an account that has them.
	// A failed read is an error with a retry, distinct from an account with no Stripe setup.
	const onboard = useResource<StripeAccountStatus>(
		"payments-onboard",
		async () => {
			const res = await client.api.payments.stripe.onboard.$get({ query: { detail: "1" } });
			if (!res.ok) throw new Error("Could not load your payout setup.");
			return (await res.json()) as unknown as StripeAccountStatus;
		},
		"Could not load your payout setup.",
	);
	const status = onboard.data;
	const [connecting, setConnecting] = useState(false);
	const [connectError, setConnectError] = useState<string | null>(null);
	const [dashboardUrl, setDashboardUrl] = useState<string | null>(null);

	/**
	 * The scope and grain ride the address, so a window is shareable and a reload keeps it.
	 * Only a known scope or grain is honored; anything else falls back to the defaults rather
	 * than asking for a chart nobody has.
	 */
	const cycleParam = searchParams.get("cycle");
	const requestedCycle = cycleParam && CYCLE_PARAM.test(cycleParam) ? cycleParam : null;
	const scopeParam = searchParams.get("scope");
	const scope: CreatorEarningsScope = isScope(scopeParam) ? scopeParam : "cycle";
	const grainParam = searchParams.get("grain");
	const grain: CreatorEarningsGrain = isGrain(grainParam) ? grainParam : defaultGrainFor(scope);

	/**
	 * 🚨 **The earnings read carries its own state and its own request.** A failure used to
	 * swallow the ledger block entirely, which is indistinguishable from a creator who has
	 * earned nothing; a scope that answers empty is a real answer and has to be told apart.
	 *
	 * 🚨 **The key is the whole request — scope, grain and anchor together.** A late answer
	 * for a window or chart the creator has already left is dropped by the shared resource's
	 * ordering guard, so a quarter's figures can never land under a lifetime heading and a
	 * weekly chart can never replace the daily one beside the pair that asked for it.
	 */
	const earnings = useResource<CreatorEarnings>(
		`payments-earnings:${scope}:${grain}:${requestedCycle ?? "current"}`,
		async () => {
			const res = await client.api.subscriptions.earnings.$get({
				query: {
					scope,
					grain,
					...(requestedCycle ? { cycle: requestedCycle } : {}),
				},
			});
			if (!res.ok) throw new Error("Could not load your earnings.");
			return (await res.json()) as CreatorEarnings;
		},
		"Could not load your earnings.",
	);

	/**
	 * Which cut of the selected scope is on screen. The choice is the page's, not the read's,
	 * so switching scope or grain leaves it alone; By Source is what every scope opens on.
	 */
	const [breakdown, setBreakdown] = useState<EarningsBreakdown>("source");

	const state = deriveSetupState(status);
	const balance = status?.balance ?? null;
	const held = earnings.data ? earnings.data.heldTotal : null;
	/**
	 * Digital and service money that completed and has not transferred. It is its own Payout
	 * Flow card and never folded into Held: the two figures come from different records, the
	 * credit ledger and the purchase shares, and adding them would state a total neither one
	 * can prove.
	 */
	const digitalAwaiting = earnings.data ? earnings.data.digitalSales.awaitingTransferTotal : null;

	const reading = `Reading ${scopeReadingLabel(scope)}…`;

	/**
	 * Changing the scope also resets the grain to that scope's default, then requests the new
	 * pair; the two parameters are written together so the address never names a scope and a
	 * grain the chart below is not drawing. A `cycle` already in the address is preserved
	 * untouched (and the Stripe return parameter with it), and none is ever added.
	 */
	const selectScope = (next: CreatorEarningsScope) => {
		setSearchParams(
			(prev) => {
				const params = new URLSearchParams(prev);
				params.set("scope", next);
				params.set("grain", defaultGrainFor(next));
				return params;
			},
			{ replace: true },
		);
	};

	/** The grain changes only the chart; the scope's summary and By Work totals stay whole. */
	const selectGrain = (next: CreatorEarningsGrain) => {
		setSearchParams(
			(prev) => {
				const params = new URLSearchParams(prev);
				params.set("grain", next);
				return params;
			},
			{ replace: true },
		);
	};

	const handleConnect = async () => {
		setConnecting(true);
		setConnectError(null);
		try {
			const res = await client.api.payments.stripe.onboard.$post();
			if (!res.ok) {
				// 🚨 The server's sentence is the message; a Stripe refusal with a real cause
				// is exactly what this surface exists to surface, so it is never swallowed.
				const data = (await res.json()) as { error?: string };
				setConnectError(data.error ?? "Starting setup failed. Try again.");
				setConnecting(false);
				return;
			}
			const data = (await res.json()) as { url: string };
			window.location.href = data.url;
		} catch {
			setConnectError("Starting setup failed. Try again.");
			setConnecting(false);
		}
	};

	const openStripeDashboard = async () => {
		setDashboardUrl("pending");
		try {
			const res = await client.api.payments.stripe["dashboard-link"].$post();
			if (!res.ok) {
				setDashboardUrl(null);
				return;
			}
			const data = (await res.json()) as { url: string };
			// The server mints a one-time login link; opening it is the action the button names.
			window.location.href = data.url;
		} catch {
			setDashboardUrl(null);
		}
	};

	if (onboard.firstLoad) {
		return (
			<div className="mx-auto w-full min-w-0 max-w-[1600px] px-4 py-8 sm:px-6 lg:px-8">
				<p className="text-sm text-base-content/70">Loading…</p>
			</div>
		);
	}

	return (
		<div className="mx-auto w-full min-w-0 max-w-[1600px] px-4 py-8 sm:px-6 lg:px-8">
			<h1 className="text-2xl font-bold">Payments</h1>

			<div className="mt-6 flex flex-col gap-8">
				{onboard.error && (
					<RequestFailure message={onboard.error} onRetry={onboard.reload} className="" />
				)}

				{stripeResult === "complete" && !onboard.error && state !== "connected" && (
					<div className="alert alert-info text-sm">
						<span>
							Stripe onboarding submitted. It may take a moment for your account to be fully
							activated.
						</span>
					</div>
				)}

				{stripeResult === "refresh" && (
					<div className="alert alert-warning text-sm">
						<span>Stripe onboarding link expired. Click below to continue.</span>
					</div>
				)}

				{connectError && (
					<div className="alert alert-error text-sm">
						<span>{connectError}</span>
					</div>
				)}

				{/* Setup leads only while it is the thing standing between the creator and pay. */}
				{!onboard.error && state !== "connected" && (
					<div className="card bg-base-200">
						<div className="card-body gap-4">
							<h2 className="card-title text-lg">Payout Setup</h2>

							{state === "pending" && (
								<div className="flex items-center gap-2">
									<div className="badge badge-warning">Waiting on Stripe</div>
									<span className="text-sm text-base-content/70">
										Your onboarding is submitted and Stripe is finishing its review. This clears on
										its own; nothing more is needed from you right now.
									</span>
								</div>
							)}

							{(state === "incomplete" || state === "none") && (
								<>
									<p className="text-sm text-base-content/70">
										{state === "incomplete"
											? "Your Stripe account setup is not finished yet."
											: "Connect a Stripe account to receive payments for your work. Anthers uses Stripe Connect and takes no cut; only the processor's real costs come off anything you earn, and they go to the processor, never to us."}
									</p>
									{status?.requirements && (
										<ul className="list-disc list-inside text-sm text-base-content/70 ml-2">
											{[
												...status.requirements.pastDue,
												...status.requirements.currentlyDue,
												...status.requirements.pendingVerification,
											].map((key) => (
												<li key={key}>{requirementSentence(key)}</li>
											))}
										</ul>
									)}
									<button
										type="button"
										className={`btn btn-primary btn-sm w-fit ${connecting ? "btn-disabled" : ""}`}
										onClick={handleConnect}
										disabled={connecting}
									>
										{connecting
											? "Redirecting..."
											: state === "incomplete"
												? "Continue Stripe Setup"
												: "Connect Stripe"}
									</button>
								</>
							)}
						</div>
					</div>
				)}

				{!onboard.error && state === "connected" && (
					<section aria-labelledby="payments-payout-flow" className="min-w-0">
						<h2 id="payments-payout-flow" className="text-lg font-semibold">
							Payout Flow
						</h2>
						{/* The account's own state leads, then the money in the order it moves:
						    available, pending, and the deliberate hold. A digital transfer that did
						    not complete is an exception inside Held, never a normal stage of its own. */}
						<div className="mt-3 grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
							<PayoutCard
								title="Stripe Status"
								explanation="Stripe handles the identity check, your bank account, and the final payout. The schedule controls when available money leaves Stripe for your bank."
							>
								<div
									className={`badge w-fit ${status?.payoutsEnabled ? "badge-success" : "badge-warning"}`}
								>
									{status?.payoutsEnabled ? "Ready" : "Payouts Not Ready"}
								</div>
								<p className="text-sm text-base-content/70">
									{status?.payoutsEnabled
										? "Stripe can send money to your bank."
										: "Stripe cannot send money to your bank yet."}
								</p>
								<dl className="mt-1 flex flex-col gap-2">
									{status?.externalAccount && (
										<PayoutFact label="Bank">
											{status.externalAccount.bankName || "Your bank"} ending{" "}
											{status.externalAccount.last4}
										</PayoutFact>
									)}
									{status?.schedule && (
										<PayoutFact label="Schedule">{scheduleSentence(status.schedule)}</PayoutFact>
									)}
								</dl>
							</PayoutCard>

							<PayoutCard
								title="Available at Stripe"
								explanation="This is your connected Stripe balance, ready to pay out to your bank. Each currency is separate; amounts are never combined or converted."
								footer={
									<button
										type="button"
										className="btn btn-outline btn-sm"
										onClick={openStripeDashboard}
										disabled={dashboardUrl === "pending"}
									>
										{dashboardUrl === "pending" ? "Opening Stripe…" : "Open Stripe Dashboard"}
									</button>
								}
							>
								{balance === null ? (
									<p className="text-lg font-semibold text-base-content/70">
										Stripe did not report a balance this load.
									</p>
								) : balance.available.length === 0 ? (
									<p className="text-lg font-semibold text-base-content/70">
										Nothing available yet.
									</p>
								) : (
									<div className="flex flex-col gap-2">
										{/* One amount per currency, each naming its own code: Stripe reports a
										    separate balance per currency, and they are never summed or converted
										    into one figure. */}
										{balance.available
											.filter((b) => b.currency)
											.map((b) => (
												<div key={b.currency} className="flex flex-wrap items-baseline gap-x-2">
													<p className="text-4xl font-bold tabular-nums">
														{money(b.amount / 100, b.currency)}
													</p>
													<span className="text-xs font-semibold uppercase tracking-wide text-base-content/70">
														{b.currency.toUpperCase()}
													</span>
												</div>
											))}
									</div>
								)}
								<p className="text-sm text-base-content/70">
									{status?.payoutsEnabled
										? "Ready to pay out to your bank."
										: "Available once Stripe enables payouts."}
								</p>
							</PayoutCard>

							<PayoutCard
								title="Pending at Stripe"
								explanation="Stripe is still processing this money. Card payments can take several days to settle. A date is when Stripe next expects some of it to clear, never a promise for the whole pending amount."
							>
								{balance === null ? (
									<p className="text-2xl font-bold tabular-nums">—</p>
								) : balance.pending.length === 0 ? (
									<p className="text-lg font-semibold text-base-content/70">Nothing pending.</p>
								) : (
									<>
										<div className="flex flex-col gap-3">
											{balance.pending
												.filter((b) => b.currency)
												.map((b) => (
													<div key={b.currency}>
														<p className="text-2xl font-bold tabular-nums">
															{money(b.amount / 100, b.currency)}
														</p>
														<p className="text-xs text-base-content/70">
															{availabilitySentence(b.availableOn)}
														</p>
													</div>
												))}
										</div>
										<p className="text-sm text-base-content/70">Still clearing at Stripe.</p>
									</>
								)}
							</PayoutCard>

							<PayoutCard
								title="Held at Anthers"
								explanation="Support and physical goods wait here deliberately. Support is held for fourteen days after settlement; a physical good is held until delivery and the buyer's seven-day problem window closes. Digital sales normally transfer at completion, so a stuck transfer appears as a warning rather than another stage."
							>
								<p className="text-2xl font-bold tabular-nums">
									{held === null ? "—" : `$${held}`}
								</p>
								<dl className="flex flex-col gap-2">
									<PayoutFact label="Support">14 days after settlement</PayoutFact>
									<PayoutFact label="Goods">Delivery plus the problem window</PayoutFact>
								</dl>
								{/* A digital sale normally transfers at completion. A positive figure here is
								    an exception, so it belongs inside the hold card as a warning rather than
								    appearing as a normal stage every creator must pass through. */}
								{digitalAwaiting !== null && !isZeroMoney(digitalAwaiting) && (
									<div
										role="alert"
										className="mt-1 rounded-lg border border-warning/50 bg-warning/10 p-3 text-sm"
									>
										<p className="font-medium">${digitalAwaiting} Has No Completed Transfer</p>
										<p className="mt-1 text-base-content/70">
											Payouts may be disabled, or a retry may still be pending.
										</p>
									</div>
								)}
							</PayoutCard>
						</div>
					</section>
				)}

				<section aria-labelledby="payments-earnings" className="min-w-0">
					{/* One header for the three controls, so the scope, the grain and the cut read as
					    one question about one window. The scope and grain are native labeled selects;
					    the breakdown is the shared segmented control the lifetime ledger also uses. */}
					<div className="flex flex-wrap items-end justify-between gap-3">
						<h2 id="payments-earnings" className="text-lg font-semibold">
							Earnings
						</h2>
						<div className="flex flex-wrap items-end gap-3">
							<div className="flex flex-col gap-1">
								<label
									htmlFor="earnings-scope"
									className="text-xs font-medium uppercase tracking-wide text-base-content/50"
								>
									Scope
								</label>
								<select
									id="earnings-scope"
									className="select select-sm select-bordered"
									value={scope}
									onChange={(e) => selectScope(e.target.value as CreatorEarningsScope)}
								>
									{SCOPE_OPTIONS.map((option) => (
										<option key={option} value={option}>
											{scopeName(option)}
										</option>
									))}
								</select>
							</div>
							<div className="flex flex-col gap-1">
								<label
									htmlFor="earnings-grain"
									className="text-xs font-medium uppercase tracking-wide text-base-content/50"
								>
									Grain
								</label>
								<select
									id="earnings-grain"
									className="select select-sm select-bordered"
									value={grain}
									onChange={(e) => selectGrain(e.target.value as CreatorEarningsGrain)}
								>
									{GRAIN_OPTIONS.map((option) => (
										<option key={option} value={option}>
											{grainName(option)}
										</option>
									))}
								</select>
							</div>
							<BreakdownControl
								label="Earnings breakdown"
								options={BREAKDOWN_OPTIONS}
								value={breakdown}
								onChange={setBreakdown}
							/>
						</div>
					</div>

					{breakdown === "work" ? (
						<div className="mt-3 flex flex-col gap-4">
							<div className="card min-w-0 bg-base-200">
								<div className="card-body gap-4 p-4 sm:p-6">
									{earnings.error && (
										<RequestFailure
											message={earnings.error}
											onRetry={earnings.reload}
											className=""
										/>
									)}
									{earnings.data ? (
										<EarningsSummary earnings={earnings.data} layout="wide" />
									) : earnings.error ? null : (
										<p className="text-sm text-base-content/70" role="status">
											{reading}
										</p>
									)}
								</div>
							</div>
							<div className="card min-w-0 bg-base-200">
								<div className="card-body min-w-0 gap-3 p-4 sm:p-6">
									{/* 🚨 The current pair's own answer only. By Work must never borrow another
									    scope's rows, because they are a division of a window the heading above
									    no longer names. */}
									{earnings.data ? (
										<CycleWorkBreakdown earnings={earnings.data} />
									) : earnings.error ? null : (
										<p className="text-sm text-base-content/70" role="status">
											{reading}
										</p>
									)}
								</div>
							</div>
						</div>
					) : (
						<div className="mt-3 grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-5">
							<div className="card min-w-0 bg-base-200 lg:col-span-3">
								<div className="card-body min-w-0 gap-3 p-4 sm:p-6">
									{earnings.data ? (
										<Suspense
											fallback={
												<div
													className="h-[320px] animate-pulse rounded-lg bg-base-300"
													aria-hidden="true"
												/>
											}
										>
											<CycleEarningsChart earnings={earnings.data} />
										</Suspense>
									) : earnings.error ? (
										<p className="text-sm text-base-content/70">
											The chart could not load with your earnings.
										</p>
									) : (
										<p className="text-sm text-base-content/70" role="status">
											{reading}
										</p>
									)}
								</div>
							</div>

							<div className="card min-w-0 bg-base-200 lg:col-span-2">
								<div className="card-body gap-4 p-4 sm:p-6">
									{earnings.error && (
										<RequestFailure
											message={earnings.error}
											onRetry={earnings.reload}
											className=""
										/>
									)}
									{earnings.data ? (
										<EarningsSummary earnings={earnings.data} />
									) : earnings.error ? null : (
										<p className="text-sm text-base-content/70" role="status">
											{reading}
										</p>
									)}
								</div>
							</div>
						</div>
					)}

					{/* ⭐ Lifetime money movement is deliberately secondary and deliberately inside this
					    one Earnings section. It answers a different question from the scope summary above:
					    held, transferred and recovered are counted from each credit's own settlement, so
					    they stay off the scope's gross figures and never follow its selector. */}
					{scope === "lifetime" && earnings.data && (
						<div className="mt-6 border-t border-base-content/10 pt-4">
							<h3 className="text-sm font-semibold">Lifetime Money Movement</h3>
							<p className="mt-1 text-sm text-base-content/60">
								Support and physical goods reconcile against the credit ledger. Digital and service
								sales are reported separately, by completion and transfer state. These figures do
								not follow the scope or grain above.
							</p>
							<div className="mt-3">
								<LifetimeEarnings earnings={earnings.data} />
							</div>
						</div>
					)}
				</section>
			</div>
		</div>
	);
}
