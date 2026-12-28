// SPDX-License-Identifier: Apache-2.0
//
// Resource: "How our pay compares" — a dense, information-first head-to-head of
// what reaches a creator on Anthers versus each platform they already know. One
// tab per platform (YouTube, Spotify, Steam, Bandcamp, Patreon, Substack); each
// tab shows the relevant transaction(s) side by side.
//
// Framing (the support model): lead with the 0% cut. Anthers takes NOTHING from any
// creator transaction — no fee on monthly support, no fee on a sale — and the Time
// Pool (funded by what fans point at the platform) is distributed to creators by time.
//   • Since 2026-08-03 the at-cost card fee comes OUT of the price rather than
//     riding on top, because mandatory-fee disclosure law requires an advertised
//     price to contain every mandatory fee. So the honest claim is "Anthers takes
//     no cut" — unconditionally true — NOT "100% to the creator", which is retired.
//   • On a direct sale the creator receives the listed price less at-cost card
//     processing, which goes to Stripe. That is the only deduction — the buyer's
//     first download was charged at cost until 2026-08-12 and is now free.
//   • On monthly support there is no platform fee at all; only the pro-rata share of
//     the at-cost card fee on the fan's whole monthly charge comes out.
//
// EVERY row is all-in take-home at the same list price, per the wiki's *How Anthers Talks About Itself* § Comparisons.
// Rival figures include THEIR payment processing, because every platform pays the
// same card cost — comparing our all-in against their headline cut would flatter us
// and a creator would catch it. Where a rival wins (Steam below ~$1.11) or ties
// (Bandcamp Friday), the row says so. Competitor rates checked 2026-08-03 and
// perishable — re-check before publishing.
//   • On streaming the creator earns their share of what every user gives creators —
//     the Time Pool paid by time, plus the Sticker budget the user aims by hand, and
//     unspent budget rejoins the pool — the same rate for every medium (equal-time).
//     Anthers profits $0.
//
// Positioning (important): streaming is a secondary financial benefit, not the
// headline. Under equal-time a music hour earns the same Time Pool share as a video
// hour (V3's per-GiB penalty on cheap-to-stream media is gone), so we no longer
// under-pay music — but we deliberately do NOT pitch streaming as out-earning
// YouTube/Spotify per hour. Its real value is reach: your public work is available
// effectively at cost, with no ads and no profit-taking. The earnings levers are
// monthly backing and direct sales, and Anthers takes no cut of either.
//
// Anthers figures derive from packages/shared/src/constants.ts (PUBLIC_ACCESS_PRICE $3,
// timePoolFor(PUBLIC_ACCESS_PRICE) $1.50). There is no delivery charge anywhere — it was retired
// 2026-08-12 — and no platform
// fee on a purchase — that went 2026-08-03. Competitor figures are their public
// rates, checked 2026-08-03 and perishable; re-check before publishing.
//
// Styled like the calculators (dense, DaisyUI-native, plain — no Meadow decor), so
// it reads as one set with the rest of Resources.

import {
	CARD_RATE,
	cardFeeDisplay,
	taxServiceFeeDisplay,
	PUBLIC_ACCESS_PRICE,
	stickerBudgetFor,
	thresholdForBadge,
	timePoolByTimeFor,
	timePoolFor,
} from "@anthers/shared/constants";
import { SALE_TABLE } from "@anthers/shared/figures";
import { Link } from "@anthers/web-shared/router";
import { useState } from "react";
import { CalcNotes, CalcPageHeader, SegControl } from "../components/calculators/ui";
import { useAnthersLadder } from "../lib/anthers-ladder";

// ─── Comparison data ─────────────────────────────────────────────────────────

/** How a "cut" reads: a for-profit skim (out of the creator's share), or nothing at
 * all. `foundation` is retained for the type but is no longer used on any row —
 * Anthers takes $0 from every creator transaction. */
type CutKind = "foundation" | "profit" | "none";

interface Side {
	/** Headline: what reaches the creator (a $ figure or a share). */
	keep: string;
	/** The basis under the headline. */
	keepSub?: string;
	/** What this party takes on the transaction. */
	cut: string;
	/** Nature of that take (drives the label + tone). Defaults to for-profit. */
	cutKind?: CutKind;
}

interface Matchup {
	/** The representative transaction. */
	scenario: string;
	/** Short tag: Streaming / Digital / Physical / Subscription / Purchase. */
	kind: string;
	anthers: Side;
	rival: Side;
	/** An honest one-line caveat. */
	note?: string;
}

interface Platform {
	id: string;
	label: string;
	/** One line: what they are + their headline take. */
	blurb: string;
	matchups: Matchup[];
}

// What a fan gives Anthers sets what they bring creators each month — half of it, in
// two channels, so Root $1.50 · Sprout $3 · Petal $4.50 · Blossom $6, and it keeps
// climbing past Blossom. The by-time pool is two thirds of that and the fan's Sticker
// budget the other third, and a fan who hands out nothing has it all paid by time. Split
// across everyone they watch, it lands roughly $0.03–0.60 per view-hour depending on how
// much they give and how much they watch — the same rate for every medium (equal-time).
// Anthers takes none of it.
const RANKS = ["root", "sprout", "petal", "blossom"] as const;
const PAID_TO_CREATORS = RANKS.map((b) => timePoolFor(thresholdForBadge(b)));
/** Derived, never typed — read from the published `SALE_TABLE`. */
const SALE_10_1GIB = SALE_TABLE.find((r) => r.label === "game-10-1gib")!;
const SALE_25_PHYSICAL = SALE_TABLE.find((r) => r.label === "merch-25-physical")!;
/**
 * A rival's all-in take-home at the SAME list price: their revenue share off, then the
 * same at-cost card processing every platform pays.
 *
 * Derived rather than typed because the wiki's *How Anthers Talks About Itself* § Comparisons binds us to all-in against
 * all-in — so a rival's row has to move when the card cost moves, exactly as ours
 * does. Quoting their headline cut against our all-in would flatter us, and a creator
 * would catch it.
 */
const rivalSaleNet = (sale: { price: string; cardFee: string }, share: number) =>
	(Number(sale.price) * (1 - share) - Number(sale.cardFee)).toFixed(2);
const BANDCAMP_DIGITAL = rivalSaleNet(SALE_10_1GIB, 0.15);
const STEAM_CUT = "$3.00";

const money = (n: number) => `$${n.toFixed(2)}`;
/** The price below which Steam's absorbed 30% beats a flat card fee: the flat fee divided
 * by the margin where a percentage beats a flat deduction (0.3 − CARD_RATE). Derived, never
 * typed — it moves with the card rate (packages/shared/src/scenarios.ts warns against
 * re-typing it, having spent $1.15 on that once). */
const STEAM_CROSSING = money(0.3 / (0.3 - CARD_RATE));
const POOL_RANGE = `${money(PAID_TO_CREATORS[0])}–${money(PAID_TO_CREATORS[PAID_TO_CREATORS.length - 1])}`;
/** The reference streamer both this page and /for-creators quote: Sprout ($6 a month to
 *  Anthers), ~28 watch-hours a month → their creator money ÷ those hours. */
const REF_HOURS = 28;
const REF_HR_PAY = money(timePoolFor(thresholdForBadge("sprout")) / REF_HOURS);

/**
 * The monthly-support scenario, and the basis every rival row is scaled to.
 *
 * Two Public Access prices is the editorial choice, written as that rather than a bare 6
 * so it moves if the price does. ⚠️ /for-creators had the same constant and the unit
 * retirement broke it there — the multiplication was dropped and the count left behind,
 * so that page computed $2 while its own note still promised the user $6.
 */
const SEED_SPEND = PUBLIC_ACCESS_PRICE * 2;
/** What a rival keeps of the same $6 after its headline cut, and its card cost. */
const rivalKeeps = (cutRate: number) => money(SEED_SPEND * (1 - cutRate));
const CARD_ON_SEEDS = money(cardFeeDisplay(SEED_SPEND));
const TAX_ON_SEEDS = money(taxServiceFeeDisplay(SEED_SPEND));
/** What Anthers delivers on the same $6: the support less the at-cost card fee and the
 * worst-case Stripe tax-service fee, and no cut. */
const SEED_NET = money(SEED_SPEND - cardFeeDisplay(SEED_SPEND) - taxServiceFeeDisplay(SEED_SPEND));
/** What Patreon delivers on the same $6: 10% platform fee, then the same card cost. */
const RIVAL_SEED_NET = money(SEED_SPEND * 0.9 - cardFeeDisplay(SEED_SPEND));
/** What Substack delivers on the same $6: 10%, Stripe, and the ~0.7% recurring-billing
 * fee every subscription started since mid-2024 carries. Matches 31.06's generated
 * table ($4.88 at $6), which includes the fee. */
const SUBSTACK_SEED_NET = money(SEED_SPEND * 0.9 - cardFeeDisplay(SEED_SPEND) - SEED_SPEND * 0.007);

// Anthers' per-transaction facts, reused across tabs. Anthers' cut is a literal $0
// everywhere; the one thing that comes out of a price is at-cost card processing, paid
// to the processor.
const A_STREAM: Side = {
	keep: "~$0.03–0.60 / hr",
	keepSub: `your share of what the fan gives creators each month — their Time Pool by time, plus the Sticker budget they aim by hand; the same rate for every medium (a Sprout fan watching ~${REF_HOURS} hrs pays ~${REF_HR_PAY}/hr)`,
	cut: "$0",
	cutKind: "none",
};
/** A direct sale. Anthers' cut is a literal $0 — the one thing that comes out of the
 * listed price is at-cost card processing, paid to Stripe. `net` is what actually
 * reaches the creator. */
const aPrice = (list: string, net: string): Side => ({
	keep: net,
	keepSub: `your ${list} list, less at-cost payment processing (card processing and, where Stripe Tax calculates tax, its 0.5% tax-calculation fee), and Anthers takes none of it`,
	cut: "$0",
	cutKind: "none",
});
const A_SEED: Side = {
	keep: SEED_NET,
	keepSub: `$${SEED_SPEND} a month less at-cost payment processing (${CARD_ON_SEEDS} of card processing and at worst ${TAX_ON_SEEDS} of tax-service fee on the whole monthly charge); no platform cut, no payout processing`,
	cut: "$0",
	cutKind: "none",
};

const PLATFORMS: Platform[] = [
	{
		id: "youtube",
		label: "YouTube",
		blurb:
			"Ad-supported video. Creators get 55% of the ad revenue their long-form views generate (45% on Shorts).",
		matchups: [
			{
				scenario: "A fan streams 1 hour of your 1080p video",
				kind: "Streaming",
				anthers: A_STREAM,
				rival: {
					keep: "55% of the revenue",
					// YouTube Premium really is pooled by watch-time; that is THEIR mechanism and
					// their word for it. The wiki's *How Anthers Talks About Itself* bans it for OURS, and § Comparisons
					// binds us to describing a rival accurately — renaming their metric to suit our
					// vocabulary would misdescribe them, which is the worse failure.
					keepSub: "≈ $0.05–0.20/hr on Premium (a ~$16 sub pooled by watch-time); pennies on ads",
					cut: "45%",
				},
				note: `What a fan gives Anthers sets what creators get (${money(timePoolFor(PUBLIC_ACCESS_PRICE))} of every $${PUBLIC_ACCESS_PRICE}): ${money(timePoolByTimeFor(PUBLIC_ACCESS_PRICE))} in a Time Pool split across everyone they spend time with by time, and ${money(stickerBudgetFor(PUBLIC_ACCESS_PRICE))} in a Sticker budget they hand out themselves, with whatever they leave unspent joining the pool. Anthers takes none of it and profits $0. Per hour that lands roughly where YouTube Premium does, but we don't lead with streaming: there are no ads and no profit-taking, and your real earnings come from monthly backing and direct sales. Streaming's value is reach: your public work is available effectively at cost.`,
			},
		],
	},
	{
		id: "spotify",
		label: "Spotify",
		blurb:
			"Music streaming. ~$0.004 per stream to the rights-holder, before a label or distributor takes its share.",
		matchups: [
			{
				scenario: "A fan listens to 1 hour of your music",
				kind: "Streaming",
				anthers: A_STREAM,
				rival: {
					keep: "~$0.069 / hr",
					keepSub: "$0.004/stream × ~17 songs (3:30 each); an artist keeps less after their label",
					cut: "~30% + labels",
				},
				note: `Equal-time means a music hour earns the same Time Pool share as a video hour: no per-stream micro-payment, no penalty for cheap-to-stream media. Depending on how much the fan gives Anthers that's roughly comparable to Spotify, and ad-free. But streaming isn't where the money is: monthly backing and direct album/merch sales are, and Anthers takes no cut of either.`,
			},
		],
	},
	{
		id: "steam",
		label: "Steam",
		blurb: "Game storefront. Takes 30% of every sale (25% above $10M, 20% above $50M).",
		matchups: [
			{
				scenario: "A fan buys your $10 game",
				kind: "Digital purchase",
				anthers: aPrice(`$${SALE_10_1GIB.price}`, `$${SALE_10_1GIB.creatorReceives}`),
				rival: {
					keep: "$7.00",
					keepSub: "70%; Valve absorbs card processing inside its 30%",
					cut: `30% (≈ ${STEAM_CUT})`,
				},
				note: `Both figures are all-in take-home. Anthers takes $0; the $${SALE_10_1GIB.cardFee} of card processing and at worst $${SALE_10_1GIB.taxServiceFee} of Stripe tax service that leave your $${SALE_10_1GIB.price} are paid at cost to Stripe. Steam's ${STEAM_CUT} is a cut. One honest caveat: below about ${STEAM_CROSSING} Steam pays MORE, because their 30% on a $1 sale is roughly the flat card fee and they absorb processing; a percentage model beats a flat-fee model at the very bottom.`,
			},
		],
	},
	{
		id: "bandcamp",
		label: "Bandcamp",
		blurb:
			"Direct-to-fan music store. 15% on digital (10% after $5k/yr in sales), 10% on physical.",
		matchups: [
			{
				scenario: "A fan buys your $10 album (download)",
				kind: "Digital purchase",
				anthers: aPrice(`$${SALE_10_1GIB.price}`, `$${SALE_10_1GIB.creatorReceives}`),
				rival: {
					keep: `$${BANDCAMP_DIGITAL}`,
					keepSub: "85% less the same card processing everyone pays (→ 90% after $5k in sales)",
					cut: "15% (→ 10% after $5k)",
				},
				// Bandcamp Friday is a TIE, and saying so is the point. They waive the
				// revenue share entirely that day, which lands an artist on the same
				// figure we pay every day — conceding it costs nothing and is what makes
				// the rest of these rows believable.
				note: `Both figures are all-in. Bandcamp's headline is 15%, but processing comes out of the remainder too, so the honest comparison is $${SALE_10_1GIB.creatorReceives} against $${BANDCAMP_DIGITAL}, not against 85% of the list price. Worth conceding: on Bandcamp Friday they waive the revenue share entirely, which puts an artist at $${SALE_10_1GIB.creatorReceives} too, an exact tie. Their best day is our every day.`,
			},
			{
				scenario: "A fan buys your $25 vinyl",
				kind: "Physical purchase",
				anthers: aPrice(`$${SALE_25_PHYSICAL.price}`, `$${SALE_25_PHYSICAL.creatorReceives}`),
				rival: {
					keep: `$${rivalSaleNet(SALE_25_PHYSICAL, 0.1)}`,
					keepSub: "90% less the same card processing",
					// Computed from the rival's own share, never typed: the guard read a cut
					// that happened to equal a generated figure and correctly said so.
					cut: `10% (≈ $${rivalSaleNet(SALE_25_PHYSICAL, 0.1)})`,
				},
				note: `Both all-in. Nothing ships through us and there is no fee on a sale, so the only deductions from your $${SALE_25_PHYSICAL.price} are card processing and, where Stripe Tax calculates tax, its 0.5% tax-calculation fee. Excludes production and shipping, a real cost on any platform.`,
			},
		],
	},
	{
		id: "patreon",
		label: "Patreon",
		blurb:
			"Membership platform. 10% on subscriptions and one-time purchases, plus payment processing.",
		matchups: [
			{
				scenario: `A fan supports you $${SEED_SPEND} / month`,
				kind: "Support",
				anthers: A_SEED,
				rival: {
					keep: RIVAL_SEED_NET,
					keepSub: `${rivalKeeps(0.1)} after their 10%, less the same card processing`,
					cut: "10% + processing",
				},
				note: `Both figures are all-in take-home on the same $${SEED_SPEND}. Anthers takes $0; the deductions are card processing (~${CARD_ON_SEEDS} here) and, where Stripe Tax calculates tax, its 0.5% tax-calculation fee (~${TAX_ON_SEEDS} at worst), charged once on the fan's WHOLE monthly charge. That is the structural difference: Patreon bills per creator, so a fan backing four creators pays four separate flat fees, while every destination rides one transaction. Back more creators on Patreon and each one nets less; on Anthers each one nets more.`,
			},
			{
				scenario: "A fan buys a $10 one-time item",
				kind: "Purchase",
				anthers: aPrice(`$${SALE_10_1GIB.price}`, `$${SALE_10_1GIB.creatorReceives}`),
				rival: {
					keep: `$${rivalSaleNet(SALE_10_1GIB, 0.1)}`,
					keepSub: "90% after their 10%, less the same card processing",
					cut: "10% + processing",
				},
				note: "Patreon now sells one-time digital products too, at the same 10% plus processing, so they belong in this row, not only the membership one.",
			},
		],
	},
	{
		id: "substack",
		label: "Substack",
		blurb: "Paid-newsletter platform. 10% on all subscriptions, plus Stripe payment processing.",
		matchups: [
			{
				scenario: `A fan subscribes at $${SEED_SPEND} / month`,
				kind: "Support",
				anthers: A_SEED,
				rival: {
					keep: SUBSTACK_SEED_NET,
					keepSub: `${rivalKeeps(0.1)} after their 10%, less Stripe processing and the ~0.7% recurring-billing fee`,
					cut: "10% + processing",
				},
				note: `Both all-in on the same $${SEED_SPEND}. Anthers takes no cut; the deductions are card processing (~${CARD_ON_SEEDS}) and, where Stripe Tax calculates tax, its 0.5% tax-calculation fee (~${TAX_ON_SEEDS} at worst), charged once on the fan's whole monthly charge. Substack's 10% is before Stripe, and subscriptions started after mid-2024 also carry a recurring-billing fee of roughly 0.5–0.7% that is easy to miss.`,
			},
		],
	},
];

// ─── Page ────────────────────────────────────────────────────────────────────

export default function CreatorPayComparisonPage() {
	const [platformId, setPlatformId] = useState(PLATFORMS[0].id);
	const platform = PLATFORMS.find((p) => p.id === platformId) ?? PLATFORMS[0];
	// The seeded ladder, for the entry-price claims the closing notes quote (what a fan's
	// support for Anthers sets). The module-scope scenario figures above stay
	// constant-derived — a modeled arrangement whose parts must agree with each other.
	const ladder = useAnthersLadder();

	return (
		// `min-w-0 w-full` breaks the flex-column min-content cascade — without
		// `w-full`, `mx-auto` on a flex item disables the default
		// `align-self: stretch`, so the wrapper falls back to its content's
		// intrinsic width (up to `max-w-4xl`), which the inner cards push past
		// the mobile viewport. The `sticky -mx-4 px-4` segment control below
		// relies on this wrapper being exactly the viewport-edge width on
		// mobile, so the negative margin bleeds out to the page edge rather
		// than past it.
		<div className="max-w-4xl min-w-0 w-full mx-auto px-4 pb-16">
			<CalcPageHeader
				eyebrow="Creator pay · head-to-head"
				title="How our pay compares"
				lede={
					<>
						Anthers takes <b className="text-base-content">0%</b> of what reaches you: every{" "}
						<b className="text-base-content">dollar</b> given to you and every direct sale carries
						no platform fee at all, and what a fan gives creators is split into a Time Pool paid by
						time and a Sticker budget the fan aims by hand. What does come out of a price is at-cost
						payment processing: card processing and, where Stripe Tax calculates sales tax, its
						0.5% tax-calculation fee, both paid to the processor and never a cent to us, and nothing
						at all for delivery however large the work. The one thing that funds the platform is{" "}
						<b className="text-base-content">Anthers Support</b>: what's left of what is given to
						Anthers after the creators, its own storage allowance at cost and the card fee, funding
						the charitable programs, free access included, never subtracted from your earnings.
						Here's what actually reaches you, platform by platform.
					</>
				}
			/>

			<div className="sticky top-0 z-10 -mx-4 bg-base-100/90 px-4 py-3 backdrop-blur">
				<SegControl
					ariaLabel="Platform to compare against"
					value={platformId}
					onChange={setPlatformId}
					options={PLATFORMS.map((p) => ({ value: p.id, label: p.label }))}
				/>
			</div>

			<div className="mt-4">
				<p className="text-sm text-base-content/60 mb-4">
					<b className="text-base-content">{platform.label}.</b> {platform.blurb}
				</p>

				<div className="space-y-4">
					{platform.matchups.map((m) => (
						<MatchupCard key={m.scenario} m={m} rivalName={platform.label} />
					))}
				</div>
			</div>

			<div className="mt-6 rounded-xl border border-dashed border-base-300 bg-base-200/40 p-4 text-sm leading-relaxed text-base-content/70">
				<b className="text-base-content">The bottom line.</b> Nothing Anthers does comes out of your
				earnings. Anthers' cut is <b className="text-base-content">$0</b> on every dollar given and
				every sale; the only deductions are the real costs of moving money (card processing and,
				where Stripe Tax calculates sales tax, its 0.5% tax-calculation fee, both paid to the
				processor), and the Time Pool reaches creators whole. Where we clearly win is monthly
				backing and purchases. Streaming we treat as a public good, not a paycheck: under equal-time
				a music hour now earns the same as a video hour (no more per-medium penalty), it's ad-free,
				but we won't pretend a view-hour out-earns YouTube or Spotify. It makes your work
				discoverable at cost; your income comes from the fans who back you and buy.
			</div>

			<CalcNotes>
				<p>
					<b className="text-base-content/70">How the money moves.</b> Nothing Anthers does comes
					out of what reaches creators. Support is a{" "}
					<b className="text-base-content/70">monthly amount</b> a fan chooses. They give it
					straight to creators (no platform cut) and point some at{" "}
					<b className="text-base-content/70">Anthers</b>; that half splits into a Time Pool ({" "}
					{money(timePoolByTimeFor(ladder.publicAccessPrice))} of every ${ladder.publicAccessPrice},
					distributed to the creators they watch by time) a Sticker budget of{" "}
					{money(stickerBudgetFor(ladder.publicAccessPrice))} they aim by hand, their storage
					allowance reserved at cost, and <b className="text-base-content/70">Anthers Support</b>,
					which funds the charitable programs, free access included. On a direct sale Anthers takes
					nothing at all; the only deductions from the listed price are at-cost payment processing:
					card processing and, where Stripe Tax calculates sales tax, its 0.5% tax-calculation fee,
					both paid to the processor.
				</p>
				<p>
					<b className="text-base-content/70">Anthers streaming figures</b> are what a fan gives
					creators ÷ their monthly time, the same rate for every medium (equal-time) — both channels
					counted, since a fan who hands out no Stickers has their whole budget paid by time. Every
					${ladder.publicAccessPrice} to Anthers adds $
					{timePoolFor(ladder.publicAccessPrice).toFixed(2)} to creators (
					{PAID_TO_CREATORS.map(
						(p, i) => `${RANKS[i][0].toUpperCase() + RANKS[i].slice(1)} ${money(p)}`,
					).join(" · ")}
					, and up from there), so a fan lands roughly {POOL_RANGE} a month → about $0.03–0.60 per
					view-hour, with our reference streamer (Sprout, ~{REF_HOURS} hrs) at ~{REF_HR_PAY}.{" "}
					<b className="text-base-content/70">Competitor figures</b> are each platform's published
					rate at the same list price, with the same card processing every platform pays subtracted:
					all-in against all-in, streaming rows rough estimates. A planning comparison, not an offer
					or guarantee.
				</p>
				<p>
					Want to model your own audience?{" "}
					<Link to="/resources/creator-financials" className="link link-primary">
						Your Financials on Anthers
					</Link>{" "}
					·{" "}
					<Link to="/for-creators" className="link link-primary">
						How the model works
					</Link>
				</p>
			</CalcNotes>
		</div>
	);
}

/** One transaction, Anthers vs the rival, side by side. Anthers is tinted green. */
function MatchupCard({ m, rivalName }: { m: Matchup; rivalName: string }) {
	return (
		<div className="rounded-xl border border-base-300 bg-base-100 overflow-hidden">
			<div className="flex items-center justify-between gap-3 border-b border-base-300 bg-base-200/50 px-4 py-2.5">
				<span className="text-sm font-medium">{m.scenario}</span>
				<span className="shrink-0 font-mono text-[10px] uppercase tracking-wider text-base-content/45">
					{m.kind}
				</span>
			</div>
			<div className="grid grid-cols-1 divide-y divide-base-300 sm:grid-cols-2 sm:divide-x sm:divide-y-0">
				<SideCell name="Anthers" side={m.anthers} highlight />
				<SideCell name={rivalName} side={m.rival} />
			</div>
			{m.note && (
				<p className="border-t border-base-300 bg-base-200/30 px-4 py-2.5 text-xs leading-relaxed text-base-content/55">
					{m.note}
				</p>
			)}
		</div>
	);
}

// How each cut renders: tone for the amount + a plain-language tag for its nature.
const CUT_STYLE: Record<CutKind, { tone: string; tag: string; tagTone: string }> = {
	profit: { tone: "text-error/80", tag: "to the platform", tagTone: "text-error/50" },
	foundation: {
		tone: "text-base-content/70",
		tag: "funds the charitable programs · not a cut",
		tagTone: "text-primary/70",
	},
	none: { tone: "text-success/80", tag: "no cut, $0 to Anthers", tagTone: "text-success/60" },
};

/** One side of a matchup: who, the take-home headline, its basis, and the cut —
 * with the cut's nature (free access / profit / none) named, never hidden as "$0". */
function SideCell({ name, side, highlight }: { name: string; side: Side; highlight?: boolean }) {
	const style = CUT_STYLE[side.cutKind ?? "profit"];
	return (
		<div className={`p-4 ${highlight ? "bg-success/[0.06]" : ""}`}>
			<p
				className={`text-xs font-semibold uppercase tracking-wide ${
					highlight ? "text-success" : "text-base-content/60"
				}`}
			>
				{name}
			</p>
			<p className="mt-0.5 text-[10px] uppercase tracking-wide text-base-content/40">
				to the creator
			</p>
			<p
				className={`mt-1 font-mono text-2xl font-bold leading-none tabular-nums ${
					highlight ? "text-success" : "text-base-content"
				}`}
			>
				{side.keep}
			</p>
			{side.keepSub && (
				<p className="mt-1.5 text-xs leading-snug text-base-content/50">{side.keepSub}</p>
			)}
			<div className="mt-2.5 border-t border-base-300/70 pt-2">
				<p className="text-[10px] uppercase tracking-wide text-base-content/40">{name}'s cut</p>
				<p className={`font-mono text-xs ${style.tone}`}>{side.cut}</p>
				<p className={`text-[10px] ${style.tagTone}`}>{style.tag}</p>
			</div>
		</div>
	);
}
