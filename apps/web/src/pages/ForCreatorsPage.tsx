// SPDX-License-Identifier: Apache-2.0
//
// The For Creators marketing page — restyled into the Meadow design (matching
// /for-users). Airy editorial forest-green, Fraunces display serif over Nunito
// Sans, wrapped in the shared <MeadowDecor> (pollen + woven side vines); the
// shared LoggedOutLayout supplies the Meadow footer + grassy floor.
//
// Copy tracks the SUPPORT MODEL: one primitive, a monthly amount, pointed either at a
// creator (no platform cut, clearing that creator's gates at whatever amounts they set) or
// at Anthers (half to creators in two channels, then the fan's storage reserve and the
// card fee at cost, and a remainder funding the charitable programs, free access included).
// A fan's Badge IS the amount they give Anthers (Root → Blossom = $3 → $12, "+" beyond).
// ⚠️ **Never write a level as a count of anything** — there is no unit and no granularity
// floor — and there is no delivery line to write either, since delivery costs $0 at any
// volume and downloads are unlimited and free on both sides.
//
// 🚨 **There is one gate primitive and it points only at you.** Your work is behind one of
// YOUR Badges or it is Public Access (or sold, or both gated and sold), with no Badge
// threshold in between, and a fan's Anthers Badge opens nothing. What support for Anthers
// does is lift that fan's monthly Public Access limit (at the Public Access price) and grow
// what their month sends creators (at every level), in both channels. The free tier is
// bounded — FREE_PUBLIC_ACCESS_HOURS a month — so never write streaming as unlimited for
// everyone.
//
// The creator-side through-line, and why the page is sequenced the way it is:
// ① direct support (what fans give you + direct sales) carries no platform cut — the
// wedge, and where the 0%-cut claim is unconditionally true; ② the commons (the
// Time Pool by time, plus the fan's Sticker budget) pays for the work Anthers
// distributes for you. The distributor-pays rule ties them together: whoever distributes
// a piece of work is who pays for it. Streaming is deliberately NOT pitched as out-earning
// YouTube or Spotify per hour — its value is at-cost reach.
//
// Current product facts this page depends on (re-check in code rather than trusting a
// later comment): all eleven Work types in `@anthers/shared/content` are publishable, and
// the page's medium cards cover them; hosted browser builds are served by Anthers
// (`routes/build-delivery.ts`), and a public browser game earns Time Pool minutes by time
// like any other attended medium; reviews are a recommendation verdict with optional
// written text, never a star score, and comments live on posts; the creator side is
// Projects, Works, Posts, Payments, Orders, Analytics, and Settings.
//
// Anthers figures derive from @anthers/shared/constants (never hardcoded); competitor
// figures are rough public estimates (illustrative). Claims follow the Copy Style
// Guide (the wiki's *How Anthers Talks About Itself*): "0% cut" is now unconditionally true of EVERY creator transaction,
// but "100% to the creator" is RETIRED (2026-08-03) — the at-cost card fee comes out
// of the price. Where a cut and a price appear together the take-home figure must
// appear with them, or a user concludes the creator gets the whole list price.
// "nonprofit" is the word this page needs; the 501(c)(3) recognition of 2026-11-13
// is true and belongs on /about, not in a creator-economics page.
//
// Section flow: a brief "The problem" (what's wrong across every kind of platform)
// sets up "The solution" — an interactive matrix (how a fan supports you × the
// medium) showing what reaches the creator vs. the platform on Anthers and
// elsewhere — then "How you get paid" spells out the two channels.

import {
	BADGE_ORDER,
	badgeLabel,
	CARD_FLAT,
	CARD_RATE,
	cardFeeDisplay,
	FREE_STORAGE_GIB,
	PUBLIC_ACCESS_PRICE,
	STORAGE_PER_GIB_MONTH_LABEL,
	stickerBudgetFor,
	taxServiceFeeDisplay,
	thresholdForBadge,
	timePoolByTimeFor,
	timePoolFor,
} from "@anthers/shared/constants";
import { SALE_TABLE } from "@anthers/shared/figures";
import { FREE_PUBLIC_ACCESS_HOURS } from "@anthers/shared/public-access";
import { useAuth } from "@anthers/web-shared/auth";
import { BrandGlyph } from "@anthers/web-shared/decor/BrandGlyph";
import { Sprig } from "@anthers/web-shared/decor/LineArt";
import { MeadowDecor } from "@anthers/web-shared/decor/MeadowDecor";
import { Reveal } from "@anthers/web-shared/decor/Reveal";
import { Card, Eyebrow, H2, Lede, Section, SignpostCard } from "@anthers/web-shared/decor/sections";
import { AnthersBadgeMark } from "@anthers/web-shared/economics";
import { FONTS } from "@anthers/web-shared/fonts";
import { usePageTitle } from "@anthers/web-shared/page-title";
import { Link } from "@anthers/web-shared/router";
import {
	ArrowDownTrayIcon,
	ArrowPathIcon,
	CalendarDaysIcon,
	ChartBarIcon,
	ChatBubbleLeftRightIcon,
	CheckIcon,
	CurrencyDollarIcon,
	DocumentTextIcon,
	EyeIcon,
	FilmIcon,
	HeartIcon,
	LockClosedIcon,
	MusicalNoteIcon,
	PaintBrushIcon,
	PencilSquareIcon,
	PhotoIcon,
	PlayCircleIcon,
	PuzzlePieceIcon,
	ServerStackIcon,
	ShieldCheckIcon,
	ShoppingBagIcon,
	Squares2X2Icon,
	UserGroupIcon,
} from "@heroicons/react/24/outline";
import { useState } from "react";
import { FAQBlock } from "../components/ui/FAQ";
import { useAnthersLadder } from "../lib/anthers-ladder";
import { creatorUrl } from "../lib/creator";
import { WIKI_WHAT_YOU_KEEP_URL } from "../lib/wiki";

const serif = { fontFamily: FONTS.fraunces };

/** Whole dollars render bare ($6); fractional amounts keep cents ($1.50). */
const fmtMoney = (n: number) => (Number.isInteger(n) ? `$${n}` : `$${n.toFixed(2)}`);
/** Two-decimal money for the tables, where every column aligns on cents. */
const fmtMoney2 = (n: number) => `$${n.toFixed(2)}`;

export default function ForCreatorsPage() {
	usePageTitle("For Creators");
	const { isAuthenticated } = useAuth();
	// The seeded ladder, for the claims this page quotes a creator: what a fan's support
	// for Anthers sets (the entry price, the Time Pool share of it) and the modeled
	// scenario two Public Access prices wide. The constants stand in until the fetch
	// lands; the figures are ladder claims, so the rows own them.
	const { publicAccessPrice } = useAnthersLadder();
	// /signup is the one signup door since 2026-10-02 — /subscribe is now only a
	// redirect to it (the old URL is in circulation in marketing surfaces), and a hop
	// through a redirect is not better than a direct link. Signed-in creators land on
	// the creator side, which is their home.
	const startHref = isAuthenticated ? creatorUrl("/") : "/signup";

	return (
		<MeadowDecor floor={false} style={{ fontFamily: FONTS.nunito }}>
			{/* Hero */}
			<header className="bg-base-200/70">
				<div className="mx-auto max-w-5xl px-6 pt-24 pb-20 text-center">
					<Reveal>
						<Sprig className="mx-auto mb-5 h-11 w-11 text-primary/60" />
						<p className="mb-5 text-xs font-semibold uppercase tracking-[0.22em] text-primary">
							For Creators
						</p>
						<h1
							style={serif}
							className="text-balance text-4xl font-light leading-[1.08] tracking-tight sm:text-6xl lg:text-7xl"
						>
							Publish your work.
							<br />
							<em className="font-medium text-primary not-italic">Keep what you earn.</em>
						</h1>
					</Reveal>
					<Reveal delay={150}>
						<p className="mx-auto mt-8 max-w-4xl text-lg leading-relaxed text-base-content/75">
							Anthers is Patreon, Bandcamp, Steam, and itch.io in one place: videos, games, music,
							writing, comics, software, and more under one roof, with one identity and one
							audience. Anthers takes <strong>0%</strong> of every dollar given to you and every
							sale; there is no cut and no skim. The only deductions are at-cost payment processing:
							card processing and, where Stripe Tax calculates sales tax, its 0.5% tax-calculation
							fee. Both go to the processor and never to us.
						</p>
					</Reveal>
					<Reveal delay={300}>
						<div className="mt-9 flex flex-wrap justify-center gap-3">
							<Link
								to={startHref}
								className="btn btn-primary btn-lg rounded-lg px-8 transition duration-200 motion-safe:hover:-translate-y-0.5"
							>
								Start Creating
							</Link>
							{/* ⚠️ This read "See What Others Built" and pointed at `/demo-creator-page`
							    until that demo was deleted on 2026-08-30. It is deliberately not
							    repointed at `/discovery`, the only place real creator pages are
							    gathered: that route is behind `RequireAuth`, so a logged-out
							    visitor following this button would land on the login wall rather
							    than on the work. The secondary CTA answers the paragraph above it
							    instead — the page has just claimed 0%, and this is where a
							    skeptic goes to check it. It points at the wiki's per-platform
							    comparison, so the answer is one click away. */}
							<a
								href={WIKI_WHAT_YOU_KEEP_URL}
								target="_blank"
								rel="noopener noreferrer"
								className="btn btn-outline btn-lg rounded-lg border-base-content/20 px-7 transition duration-200 motion-safe:hover:-translate-y-0.5"
							>
								Check Our Math
							</a>
						</div>
						<BrandGlyph
							name="divider-botanical"
							className="-mb-20 -mt-5 h-24 w-52 text-primary/45"
						/>
					</Reveal>
				</div>
			</header>

			{/* The problem — brief: what's wrong across every kind of platform */}
			<Section>
				<Reveal>
					<Eyebrow>The Problem</Eyebrow>
					<H2>The creator internet is rigged</H2>
					<Lede>
						Every kind of platform has its own way of taking from creators, and none of them gives
						you one place for all of it.
					</Lede>
				</Reveal>
				<div className="mx-auto mt-12 grid max-w-4xl gap-x-10 gap-y-8 text-left sm:grid-cols-2">
					<Reveal delay={0}>
						<Feature
							icon={<CurrencyDollarIcon className="h-6 w-6" />}
							title="Storefronts skim every sale"
							description="Steam, the App Store, and the rest take 10–30% of everything your fans pay you."
						/>
					</Reveal>
					<Reveal delay={80}>
						<Feature
							icon={<EyeIcon className="h-6 w-6" />}
							title="Ad platforms pay pennies"
							description="Ad-supported video and social platforms hand you a sliver of the revenue and turn your audience into the product."
						/>
					</Reveal>
					<Reveal delay={160}>
						<Feature
							icon={<LockClosedIcon className="h-6 w-6" />}
							title="Memberships skim and silo"
							description="Patreon, Twitch, and Substack take a cut of your supporters' money and keep your audience locked in their silo."
						/>
					</Reveal>
					<Reveal delay={240}>
						<Feature
							icon={<Squares2X2Icon className="h-6 w-6" />}
							title="Your work is scattered"
							description="A game, a soundtrack, a devlog, and a zine should not need four platforms and four separate audiences."
						/>
					</Reveal>
				</div>
			</Section>

			{/* The solution — 0% cut on support and sales; explore the economics live */}
			<Section tint>
				<Reveal>
					<Eyebrow>The Solution</Eyebrow>
					<H2>When someone pays you, that's what you get paid</H2>
					<Lede>
						What a fan gives you and anything they buy from you carry no platform cut at all, so the
						only things that come out are at-cost payment processing: card processing and, where
						Stripe Tax calculates sales tax, its 0.5% tax-calculation fee. Streaming is the other
						side: it makes your work discoverable, serves it at cost, and pays you from the Time
						Pool for the time people spend with it.
					</Lede>
					<Lede>
						Try each way a fan can support you, and see what reaches you, what the platform keeps,
						and where the rest goes.
					</Lede>
				</Reveal>
				<Reveal delay={80} className="mt-12">
					<SolutionExplorer />
				</Reveal>
			</Section>

			{/* Transparent pricing — the itemized receipt behind the pass-through pricing */}
			<Section>
				<Reveal>
					<Eyebrow>Transparent by Design</Eyebrow>
					<H2>Transparent Pricing, Not Platform Rent</H2>
					<Lede>
						At checkout, buyers see exactly where every penny goes: no hidden fees and no opaque
						"revenue share." Real infrastructure costs are passed through at cost, and the only one
						a creator ever meets is storage.
					</Lede>
				</Reveal>
				<div className="mx-auto mt-12 grid max-w-4xl gap-6 text-left md:grid-cols-2">
					<Reveal className="h-full">
						<Card className="h-full min-w-0">
							<h3 style={serif} className="mb-4 text-lg font-medium">
								Example: a {fmtMoney(Number(SALE_10_2GIB.price))} game
							</h3>
							<div className="flex flex-col gap-2.5 text-sm">
								<ReceiptLine
									label="Listed price (buyer pays)"
									amount={`$${SALE_10_2GIB.price}`}
									bold
								/>
								<ReceiptLine
									label={`Card processing (${(CARD_RATE * 100).toFixed(1)}% + $${CARD_FLAT.toFixed(2)})`}
									amount={`−$${SALE_10_2GIB.cardFee}`}
								/>
								<ReceiptLine
									label="Stripe tax service (0.5% where it calculates tax)"
									amount={`−$${SALE_10_2GIB.taxServiceFee}`}
								/>
								<ReceiptLine label="Delivery (unlimited downloads, any size)" amount="−$0.00" />
								<ReceiptLine label="Anthers (no cut)" amount="−$0.00" />
								<div className="my-1 border-t border-base-content/10" />
								<ReceiptLine
									label="You receive"
									amount={`$${SALE_10_2GIB.creatorReceives}`}
									bold
									accent
								/>
							</div>
							<p className="mt-3 text-xs leading-relaxed text-base-content/45">
								The buyer pays your listed price plus sales tax, and nothing else. The deductions
								are card processing and, where Stripe Tax calculates tax, its 0.5% tax-calculation
								fee; both go to the payment processor, never to Anthers. Delivery costs nothing
								however large the file or however often it is downloaded.
							</p>
						</Card>
					</Reveal>
					<Reveal delay={110} className="h-full">
						<div className="flex h-full flex-col justify-center gap-6">
							<PricePoint icon={<ShieldCheckIcon className="h-5 w-5" />} title="No Percentage Cut">
								Anthers takes nothing from a sale or from monthly support. The only deductions are
								at-cost payment processing: card processing and, where Stripe Tax calculates sales
								tax, its 0.5% tax-calculation fee, both shown before anyone pays or publishes.
							</PricePoint>
							<PricePoint icon={<EyeIcon className="h-5 w-5" />} title="Full Visibility">
								Every line is itemized and explained, so buyers know what they are paying for and
								creators know what they will receive.
							</PricePoint>
							<PricePoint icon={<ServerStackIcon className="h-5 w-5" />} title="At-Cost Storage">
								Every account starts with {FREE_STORAGE_GIB} GiB of storage free; each Badge rung
								bundles more, and past your allowance it is {STORAGE_PER_GIB_MONTH_LABEL} per
								GiB-month at our provider's rate, with no mark-up. That is the only creator-side
								charge, and only if you use more than you have.
							</PricePoint>
							<PricePoint icon={<HeartIcon className="h-5 w-5" />} title="Nonprofit, Not a Margin">
								What is left of a fan's monthly support to Anthers after the creators, the storage
								reserve, and the payment-processing fees funds the charitable programs, free access
								included. Anthers is a nonprofit: no investors and no profit-taking.
							</PricePoint>
						</div>
					</Reveal>
				</div>
				<div className="mx-auto mt-12 grid max-w-4xl gap-6 md:grid-cols-3">
					<Reveal delay={0} className="h-full">
						<PricingOption title="Free">
							No charge. Anyone can download it as many times as they like, and a hosted browser
							build plays right on the page; streaming it makes it Public Access, free to every
							account for up to {FREE_PUBLIC_ACCESS_HOURS} hours a month.
						</PricingOption>
					</Reveal>
					<Reveal delay={110} className="h-full">
						{/* 🚨 This card said "Pay What You Want" until 2026-08-16 and we have never built
						    it — `resolvePurchase` charges the stored price and the checkout call sends no
						    amount at all, so there was nothing behind the card. Replaced rather than
						    deleted: the third option is real and shipped, and a two-card row in a
						    three-column grid reads as something missing. */}
						<PricingOption title="Badge Access">
							Open it to supporters at a Badge rung you set, at any monthly amount. The same work
							can also carry a purchase price: a supporter who meets the rung gets it through their
							Badge, and everyone else can buy it outright.
						</PricingOption>
					</Reveal>
					<Reveal delay={220} className="h-full">
						<PricingOption title="Fixed Price">
							Set the price a buyer sees, and we show you exactly what you will receive before you
							publish. The only deductions are at-cost payment processing: card processing and,
							where Stripe Tax calculates sales tax, its 0.5% tax-calculation fee, both paid to a
							third party and never to us. Downloads are free, at any size.
						</PricingOption>
					</Reveal>
				</div>
			</Section>

			{/* Multi-media showcase */}
			<Section tint>
				<Reveal>
					<Eyebrow>Every Medium</Eyebrow>
					<H2>Every Kind of Creative Work</H2>
					<Lede>
						Anthers is not just for games. Publish videos, music, writing, comics, images, software,
						merchandise, and services, with the same tools, the same audience, and no platform cut
						on any of them.
					</Lede>
				</Reveal>
				<div className="mt-14 grid gap-6 text-left sm:grid-cols-2 lg:grid-cols-3">
					<Reveal delay={0} className="h-full">
						<MediaCard
							icon={<PuzzlePieceIcon className="h-7 w-7" />}
							title="Games & Software"
							description="Ship downloads for Windows, macOS, and Linux, host a browser build that plays right on the page, or embed one from a host you already use."
							features={[
								"Multi-platform downloads",
								"Hosted browser builds",
								"Named versions and history",
							]}
						/>
					</Reveal>
					<Reveal delay={80} className="h-full">
						<MediaCard
							icon={<FilmIcon className="h-7 w-7" />}
							title="Video"
							description="Publish trailers, devlogs, or a full series, hosted natively beside the rest of your work instead of on someone else's player."
							features={["Adaptive streaming", "Captions and previews", "Devlog and release pages"]}
						/>
					</Reveal>
					<Reveal delay={160} className="h-full">
						<MediaCard
							icon={<MusicalNoteIcon className="h-7 w-7" />}
							title="Music & Audio"
							description="Share tracks, albums, soundtracks, podcasts, and audiobooks, with a waveform player and a minute that counts the same as every other medium."
							features={["Tracks and albums", "Podcasts and audiobooks", "Streaming playback"]}
						/>
					</Reveal>
					<Reveal delay={240} className="h-full">
						<MediaCard
							icon={<DocumentTextIcon className="h-7 w-7" />}
							title="Writing, Books & Comics"
							description="Publish essays, stories, and tutorials as rich articles, or upload books and comics that readers turn page by page."
							features={["Rich-text writing", "Books and comics", "Page-by-page reader"]}
						/>
					</Reveal>
					<Reveal delay={320} className="h-full">
						<MediaCard
							icon={<PhotoIcon className="h-7 w-7" />}
							title="Images"
							description="Publish a single illustration or a full gallery, with the same page, profile, and pricing as every other kind of work."
							features={["Single images", "Image galleries", "Same pricing and access"]}
						/>
					</Reveal>
					<Reveal delay={400} className="h-full">
						<MediaCard
							icon={<ShoppingBagIcon className="h-7 w-7" />}
							title="Physical & Services"
							description="Sell merch, prints, or commissions alongside your digital work, with orders and fulfillment handled in the same creator side."
							features={["Merch and prints", "Commissions and services", "Orders and fulfillment"]}
						/>
					</Reveal>
				</div>
			</Section>

			{/* Feature showcase */}
			<Section>
				<Reveal>
					<Eyebrow>The Toolkit</Eyebrow>
					<H2>Everything you need to publish and grow</H2>
					<Lede>
						From the first upload to the payout, the creator side covers the whole arc of a release.
					</Lede>
				</Reveal>
				<div className="mx-auto mt-14 grid max-w-5xl gap-x-12 gap-y-10 text-left md:grid-cols-2">
					<Reveal delay={0}>
						<Feature
							icon={<PaintBrushIcon className="h-6 w-6" />}
							title="Rich Work and Project Pages"
							description="Thumbnails, screenshots, preview trailers, credits, and detailed descriptions, with a page built for each medium. Projects gather works and posts into a collection, and a collection can be sold as a bundle."
						/>
					</Reveal>
					<Reveal delay={80}>
						<Feature
							icon={<ArrowDownTrayIcon className="h-6 w-6" />}
							title="Builds and Versions"
							description="Upload desktop builds for multiple platforms and hosted browser builds that play in page, name each version, and keep a version history your audience can follow instead of a pile of .zips."
						/>
					</Reveal>
					<Reveal delay={160}>
						<Feature
							icon={<CalendarDaysIcon className="h-6 w-6" />}
							title="Scheduling and Pre-Releases"
							description="Open a coming-soon page with preview media before release day, and schedule a work or a post to go live when you say it does rather than at midnight."
						/>
					</Reveal>
					<Reveal delay={240}>
						<Feature
							icon={<PencilSquareIcon className="h-6 w-6" />}
							title="Posts and Devlogs"
							description="Write updates, announcements, and devlogs, attach a post to a project or work, or publish it on its own; it lands in the feeds of the people who follow you."
						/>
					</Reveal>
					<Reveal delay={320}>
						<Feature
							icon={<ChatBubbleLeftRightIcon className="h-6 w-6" />}
							title="Reviews and Comments"
							description="Every work takes a recommendation, recommended or not, with room for written notes, and the page shows the share that recommend it. Posts take comments and replies."
						/>
					</Reveal>
					<Reveal delay={400}>
						<Feature
							icon={<ChartBarIcon className="h-6 w-6" />}
							title="Your Creator Side"
							description="Manage works, projects, posts, orders, payments, and analytics from one sidebar, with payout setup through Stripe and a home that shows what needs your attention."
						/>
					</Reveal>
					<Reveal delay={480}>
						<Feature
							icon={<UserGroupIcon className="h-6 w-6" />}
							title="Creator Profiles"
							description="Your own anther on Anthers: a banner, avatar, bio, links, your Badges and credits, and every work in one place. Audiences follow you, not individual projects."
						/>
					</Reveal>
					<Reveal delay={560}>
						<Feature
							icon={<ArrowPathIcon className="h-6 w-6" />}
							title="Follow and Feed"
							// ⚠️ "Game jam entry?" sat in this list until 2026-08-17. Jams were retired
							// tables and all (migration 0037), so a feed item type named after them
							// claims a feature Anthers doesn't have — the distinction the retirement
							// sweep drew is that a jam existing *in the world* is still true (a creator
							// may upload work made for Ludum Dare) while Anthers *providing* one is not,
							// and a list of things that "show up in your timeline" is the second sense.
							description="Follow creators and get their new posts and releases in one feed, newest first, alongside your own, with no algorithm deciding what you see."
						/>
					</Reveal>
				</div>
			</Section>

			{/* Audience building */}
			<Section tint>
				<Reveal>
					<Eyebrow>Your Audience</Eyebrow>
					<H2>Build your audience in one place</H2>
					<Lede>
						Like Patreon and YouTube Memberships, but beside the work itself. Publish devlogs,
						videos, podcasts, and writing under the same profile your games live on, and your
						audience follows you rather than a platform.
					</Lede>
				</Reveal>
				<div className="mx-auto mt-12 grid max-w-4xl gap-6 text-left md:grid-cols-2">
					<Reveal delay={0} className="h-full">
						<Card className="h-full transition duration-300 motion-safe:hover:-translate-y-1 hover:shadow-md">
							<h3 style={serif} className="mb-2 text-lg font-medium">
								Native Publishing
							</h3>
							<p className="text-sm leading-relaxed text-base-content/70">
								Publish videos, audio, writing, images, comics, and games directly here, with no
								links out to YouTube or Substack; your work lives where your audience already is.
							</p>
						</Card>
					</Reveal>
					<Reveal delay={110} className="h-full">
						<Card className="h-full transition duration-300 motion-safe:hover:-translate-y-1 hover:shadow-md">
							<div className="mb-2 flex flex-wrap items-center gap-2">
								<h3 style={serif} className="text-lg font-medium">
									Importing Your Catalog
								</h3>
								<span className="badge badge-soft badge-sm">Planned, not built yet</span>
							</div>
							<p className="text-sm leading-relaxed text-base-content/70">
								One-time importers for itch.io, Patreon, Substack, and YouTube are planned and not
								built yet, so bringing an existing catalog across is still by hand. Each is meant to
								be a single step rather than a rebuild.
							</p>
						</Card>
					</Reveal>
				</div>
			</Section>

			{/* How you get paid — the support model's two channels, creator-side */}
			<Section>
				<Reveal>
					<Eyebrow>How You Get Paid</Eyebrow>
					<H2>Two Ways Money Reaches You</H2>
					<Lede>
						There's one thing to support on Anthers: a{" "}
						<strong className="font-semibold text-base-content/80">monthly amount</strong>, at
						whatever levels you set. A fan points it at you, and Anthers takes no cut of it; or at
						Anthers, where half goes to creators in two channels and the rest, after the storage
						reserve and the card cost, funds the charitable programs, free access included. Both
						reach you, neither is a cut of your earnings, and{" "}
						<strong className="font-semibold text-base-content/80">
							neither one needs the other
						</strong>
						: a fan who never gives Anthers a cent can still back you in full.
					</Lede>
				</Reveal>
				<div className="mx-auto mt-10 grid max-w-4xl gap-8 text-left sm:grid-cols-2">
					<Reveal delay={0} className="h-full">
						<SignpostCard step="1" title="Direct Support (0% Cut)" tone="creator">
							Nothing is taken from what a fan gives you directly.
							<ul>
								<li>
									<strong className="font-semibold text-base-content/85">Monthly support</strong>:
									any amount they choose, recurring like a membership, with no platform cut, and
									payouts go through your own Stripe account
								</li>
								<li>
									<strong className="font-semibold text-base-content/85">Anything you sell</strong>:
									games, albums, books, prints, merch, services. You set the price a buyer sees, and
									we show you exactly what you will receive before you publish
								</li>
								<li>
									The only deductions are at-cost payment processing (paid to a third party, never a
									cent to Anthers): on a {BADGE_SPEND_STR} monthly amount that comes to{" "}
									{BADGE_CARD_STR} of card processing and at worst {BADGE_TAX_STR} of tax-service
									fee, so you receive {BADGE_NET_STR} at worst. Delivery is free, at any size and
									any number of downloads
								</li>
							</ul>
							This is where "0% cut" is simply true, with nothing to qualify.
						</SignpostCard>
					</Reveal>
					<Reveal delay={110} className="h-full">
						<SignpostCard
							step="2"
							title="The Anthers Commons: What Creators Receive"
							tone="anthers"
						>
							Fans also point a monthly amount at{" "}
							<strong className="font-semibold text-base-content/85">the platform itself</strong>.
							Here is what that does:
							<ul>
								<li>
									puts {fmtMoney(timePoolFor(publicAccessPrice))} of every{" "}
									{fmtMoney(publicAccessPrice)} into creators on that fan's behalf, in two channels:{" "}
									{fmtMoney(timePoolByTimeFor(publicAccessPrice))} in their{" "}
									<strong className="font-semibold text-base-content/85">Time Pool</strong>, split
									across the creators they spend time with by time, and{" "}
									{fmtMoney(stickerBudgetFor(publicAccessPrice))} in a Sticker budget they hand out
									themselves; whatever they leave unspent joins the by-time split
								</li>
								<li>
									counts every medium equally: an hour of reading, listening, playing, or watching
									is the same hour
								</li>
								<li>
									raises their Badge (Root to Blossom, and a "+" beyond), which is standing and not
									a key: it opens no work of yours or anyone's
								</li>
							</ul>
							{fmtMoney(publicAccessPrice)} a month also lifts that fan's monthly Public Access
							limit, so their time with your free work is no longer capped. Whatever is left over
							funds the charitable programs, free access included, not Anthers' pocket; Anthers is a
							nonprofit with no investors and no profit-taking.
						</SignpostCard>
					</Reveal>
				</div>

				{/* The rule that ties the two channels together */}
				<Reveal delay={140} className="mx-auto mt-10 block max-w-3xl">
					<Card className="border-primary/20 bg-primary/[0.04] text-left">
						<h3 style={serif} className="mb-2 text-lg font-medium">
							Whoever hands out the work is who pays you for it
						</h3>
						<p className="text-sm leading-relaxed text-base-content/70">
							Work <em className="not-italic font-medium">you</em> hand out (behind one of your own
							gates, or sold) is paid by direct support, and draws nothing from the Time Pool. Work{" "}
							<em className="not-italic font-medium">Anthers</em> hands out (the public work you
							leave ungated, free to everyone) is paid from the Time Pool, funded by everyone
							backing the commons. Every piece of work pays you exactly once, from the side that
							carried it.
						</p>
					</Card>
				</Reveal>

				{/* What a fan brings to creators at each Badge (derived from constants) */}
				<Reveal className="mx-auto mt-12 block max-w-3xl">
					<Card className="min-w-0 overflow-hidden">
						<div className="max-w-full overflow-x-auto">
							<table className="table table-sm min-w-[560px]">
								<thead>
									<tr className="border-base-content/10">
										{["Badge", "Monthly Support", "Time Pool", "Sticker Budget", "To Creators"].map(
											(h, i) => (
												<th
													key={h}
													scope="col"
													style={serif}
													className={i === 0 ? "font-medium" : "font-medium text-right"}
												>
													{h}
												</th>
											),
										)}
									</tr>
								</thead>
								<tbody>
									{BADGE_ORDER.map((b) => {
										const n = thresholdForBadge(b);
										const isFree = b === "free";
										return (
											<tr
												key={b}
												className={
													isFree
														? "border-base-content/10 text-base-content/45"
														: "border-base-content/10"
												}
											>
												<th scope="row" className={isFree ? "font-normal" : "font-medium"}>
													{/* The mark rather than a glyph beside the name: an emblem is art on a
													    field, so it cannot be dropped into a cell as a character the way
													    the emoji it replaced could. */}
													<span className="flex items-center gap-2">
														{!isFree && <AnthersBadgeMark badge={b} size="h-5 w-5" />}
														{badgeLabel(b)}
													</span>
												</th>
												<td className="text-right tabular-nums text-base-content/70">
													{fmtMoney2(n)}
												</td>
												<td className="text-right tabular-nums text-base-content/70">
													{fmtMoney2(timePoolByTimeFor(n))}
												</td>
												<td className="text-right tabular-nums text-base-content/70">
													{fmtMoney2(stickerBudgetFor(n))}
												</td>
												<td className="text-right font-medium tabular-nums text-primary">
													{fmtMoney2(timePoolFor(n))}
													{isFree ? "*" : ""}
												</td>
											</tr>
										);
									})}
								</tbody>
							</table>
						</div>
					</Card>
				</Reveal>
				<Reveal>
					<p className="mx-auto mt-5 max-w-3xl text-xs leading-relaxed text-base-content/45">
						A fan's Badge is what they are giving Anthers right now (a point-in-time choice, not a
						rolling total of past spending), and it keeps scaling past Blossom. The Time Pool and
						Sticker Budget columns add up to half the monthly amount at every rung; what reaches you
						is your share of that month, not the whole figure, and what a fan gives you directly is
						separate and carries no platform cut. *A free account has no monthly amount to split, so
						the Time Pool Fund covers a small pool on its behalf, budgeted each month from Anthers'
						own money and published monthly; the creators a free account spends time with are paid
						just the same, for up to {FREE_PUBLIC_ACCESS_HOURS} hours of Public Access a month, and
						supporting Anthers lifts that limit. Delivery costs nothing on either side, however much
						anyone streams or downloads, and every account gets {FREE_STORAGE_GIB} GiB of storage
						free.
					</p>
				</Reveal>
			</Section>

			{/* Your ladder — your gates, Public Access, and your own Badges */}
			<Section tint>
				<Reveal>
					<Eyebrow>Your Ladder</Eyebrow>
					<H2>Build your own rungs, name them, draw them</H2>
					<Lede>
						There is one kind of gate on Anthers, and it points at{" "}
						<em className="not-italic underline decoration-primary/40">you</em>: a monthly amount
						given to you. Every work is either behind one of your Badges, sold at a price you set,
						or open to everyone, and a work can offer both a gate and a price, so a supporter clears
						it with their Badge and everyone else can buy. Nothing sits behind an Anthers Badge,
						because a commons with a velvet rope isn't one.
					</Lede>
				</Reveal>
				<div className="mx-auto mt-12 grid max-w-5xl gap-6 text-left md:grid-cols-3">
					<Reveal delay={0} className="h-full">
						<Card className="h-full transition duration-300 motion-safe:hover:-translate-y-1 hover:shadow-md">
							<div className="mb-3 flex items-center gap-3">
								<div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
									<LockClosedIcon className="h-5 w-5" aria-hidden="true" />
								</div>
								<h3 style={serif} className="text-lg font-medium">
									Your Gates
								</h3>
							</div>
							{/* ⚠️ These example rungs were `PUBLIC_ACCESS_PRICE × 1/2/3` — the Anthers
							    ladder, borrowed. Read as a creator's own options it teaches a $3 step
							    that no longer exists (the wiki's *How Anthers Talks About Itself* § The Words: no granularity floor, "$2 / $7.50
							    / $15 is as valid as $3 / $6 / $9 / $12"), so the illustration is
							    deliberately uneven and deliberately not derived from our price. */}
							<p className="text-sm leading-relaxed text-base-content/70">
								Your own rungs, at any amount you like: $2, $7.50, $15 a month, whatever suits your
								work. You name each one and choose what it opens. Because support is given
								deliberately, nobody backs into your inner circle by watching.
							</p>
						</Card>
					</Reveal>
					<Reveal delay={110} className="h-full">
						<Card className="h-full transition duration-300 motion-safe:hover:-translate-y-1 hover:shadow-md">
							<div className="mb-3 flex items-center gap-3">
								<div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
									<EyeIcon className="h-5 w-5" aria-hidden="true" />
								</div>
								<h3 style={serif} className="text-lg font-medium">
									Public Access
								</h3>
							</div>
							<p className="text-sm leading-relaxed text-base-content/70">
								Or gate nothing at all. Work you leave open is free to every account, and it still
								earns: the Time Pool pays you for the time people spend with it, so a stranger who
								has never heard of you costs you nothing and pays you anyway.
							</p>
						</Card>
					</Reveal>
					<Reveal delay={220} className="h-full">
						<Card className="h-full transition duration-300 motion-safe:hover:-translate-y-1 hover:shadow-md">
							<div className="mb-3 flex items-center gap-3">
								<div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
									<PaintBrushIcon className="h-5 w-5" aria-hidden="true" />
								</div>
								<h3 style={serif} className="text-lg font-medium">
									Your Badges
								</h3>
							</div>
							<p className="text-sm leading-relaxed text-base-content/70">
								Every rung carries a Badge, a small collectible patch your supporters wear. Pick its
								shape and color, add one of our emblems or upload your own art, and it sits beside
								Anthers' own Badges as part of the same set.
							</p>
						</Card>
					</Reveal>
				</div>
			</Section>

			{/* Your identity & work — profile + work-page previews */}
			<Section>
				<Reveal>
					<Eyebrow>Your Identity &amp; Work</Eyebrow>
					<H2>Your Home on the Internet</H2>
					<Lede>
						Every creator gets a profile that brings together everything they make, and every work
						gets a page built for its medium, from a game's downloads to a book's reader. One
						identity, one audience, one URL to share.
					</Lede>
				</Reveal>
				<div className="mx-auto mt-12 grid max-w-5xl items-start gap-10 text-left lg:grid-cols-2">
					<Reveal>
						<p className="mb-3 text-xs font-semibold uppercase tracking-wider text-primary/70">
							Your Profile
						</p>
						<Card className="overflow-hidden !p-0 text-left">
							<div className="h-24 bg-gradient-to-r from-primary/30 to-secondary/30" />
							<div className="-mt-9 p-6">
								<div className="mb-4 flex items-end gap-3">
									<div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full border-4 border-base-100 bg-base-300 text-xl font-bold text-base-content/40">
										A
									</div>
									<div className="min-w-0 pb-0.5">
										<h3 style={serif} className="truncate text-lg font-medium">
											Alex Chen
										</h3>
										<p className="truncate text-xs text-base-content/50">
											@alexchen · 2,847 followers
										</p>
									</div>
								</div>
								<p className="mb-4 text-sm leading-relaxed text-base-content/70">
									Indie game developer and composer, making puzzle games and ambient soundtracks.
									Previously shipped Lumina and Glass Garden.
								</p>
								<div className="flex gap-1 overflow-x-auto border-b border-base-content/10 text-xs sm:text-sm">
									<span className="whitespace-nowrap border-b-2 border-primary px-2.5 pb-2 font-medium text-primary">
										All Content
									</span>
									<span className="whitespace-nowrap px-2.5 pb-2 text-base-content/50">Posts</span>
									<span className="whitespace-nowrap px-2.5 pb-2 text-base-content/50">Games</span>
									<span className="whitespace-nowrap px-2.5 pb-2 text-base-content/50">Music</span>
								</div>
								<div className="mt-4 grid grid-cols-2 gap-3">
									{[
										{
											title: "Glass Garden",
											type: "Game",
											icon: PuzzlePieceIcon,
											tint: "flex h-14 items-center justify-center bg-gradient-to-br from-primary/25 to-primary/5",
										},
										{
											title: "Ambient Vol. 3",
											type: "Music",
											icon: MusicalNoteIcon,
											tint: "flex h-14 items-center justify-center bg-gradient-to-br from-secondary/25 to-secondary/5",
										},
										{
											title: "Lumina OST",
											type: "Music",
											icon: MusicalNoteIcon,
											tint: "flex h-14 items-center justify-center bg-gradient-to-br from-secondary/25 to-secondary/5",
										},
										{
											title: "Dev Diary: Shaders",
											type: "Writing",
											icon: DocumentTextIcon,
											tint: "flex h-14 items-center justify-center bg-gradient-to-br from-primary/25 to-primary/5",
										},
									].map((item) => {
										const Icon = item.icon;
										return (
											<div
												key={item.title}
												className="overflow-hidden rounded-xl border border-base-content/10 bg-base-200/60"
											>
												<div className={item.tint}>
													<Icon className="h-5 w-5 text-primary/70" aria-hidden="true" />
												</div>
												<div className="p-2.5">
													<span className="badge badge-soft badge-xs">{item.type}</span>
													<p className="mt-1 text-xs font-medium sm:text-sm">{item.title}</p>
												</div>
											</div>
										);
									})}
								</div>
							</div>
						</Card>
					</Reveal>
					<Reveal delay={120}>
						<p className="mb-3 text-xs font-semibold uppercase tracking-wider text-primary/70">
							A Work Page
						</p>
						<Card className="overflow-hidden !p-0 text-left">
							<div className="flex h-36 items-center justify-center bg-gradient-to-br from-secondary/25 to-primary/15">
								<PuzzlePieceIcon className="h-12 w-12 text-primary/50" aria-hidden="true" />
							</div>
							<div className="p-6">
								<div className="mb-2 flex flex-wrap items-center gap-2">
									<span className="badge badge-soft badge-sm">Game</span>
									<span className="badge badge-soft badge-sm badge-success">Free Download</span>
								</div>
								<h3 style={serif} className="text-xl font-medium">
									Glass Garden
								</h3>
								<p className="mt-1 text-sm leading-relaxed text-base-content/65">
									A meditative puzzle game about growing crystalline gardens. Explore procedurally
									generated environments and discover hidden patterns in the growth.
								</p>
								<div className="mt-3">
									<div className="flex items-baseline gap-2">
										<span className="text-2xl font-semibold tabular-nums text-primary">96%</span>
										<span className="text-sm text-base-content/60">recommended</span>
									</div>
									<div
										className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-base-content/10"
										aria-hidden="true"
									>
										<span className="block h-full w-[96%] rounded-full bg-primary/70" />
									</div>
									<p className="mt-1.5 text-xs text-base-content/50">123 of 128 recommended it</p>
									<p className="mt-3 rounded-xl bg-base-200/60 p-3 text-xs italic leading-relaxed text-base-content/65">
										“A quiet, generous puzzle game.”
									</p>
								</div>
								<div className="my-4 border-t border-base-content/10" />
								<h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-base-content/50">
									Downloads
								</h4>
								<div className="flex flex-col gap-2">
									<div className="flex items-center justify-between gap-2 rounded-xl bg-primary/5 p-2 text-sm">
										<div className="flex min-w-0 items-center gap-2">
											<PlayCircleIcon
												className="h-4 w-4 shrink-0 text-primary"
												aria-hidden="true"
											/>
											<div className="min-w-0">
												<span className="font-medium">Play in Browser</span>
												<span className="ml-2 text-xs text-base-content/40">hosted build</span>
											</div>
										</div>
										<span className="btn btn-primary btn-xs rounded-lg">Play</span>
									</div>
									{[
										{ platform: "Windows", file: "glass-garden-win.zip", size: "245 MB" },
										{ platform: "macOS", file: "glass-garden-mac.dmg", size: "260 MB" },
										{ platform: "Linux", file: "glass-garden-linux.tar.gz", size: "240 MB" },
									].map((dl) => (
										<div
											key={dl.platform}
											className="flex items-center justify-between gap-2 rounded-xl bg-base-200/60 p-2 text-sm"
										>
											<div className="min-w-0">
												<span className="font-medium">{dl.platform}</span>
												<span className="ml-2 hidden text-xs text-base-content/40 sm:inline">
													{dl.file}
												</span>
											</div>
											<div className="flex shrink-0 items-center gap-2">
												<span className="text-xs text-base-content/50">{dl.size}</span>
												<span className="btn btn-outline btn-xs rounded-lg">Download</span>
											</div>
										</div>
									))}
								</div>
								<div className="my-4 border-t border-base-content/10" />
								<h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-base-content/50">
									Devlog
								</h4>
								<div className="flex flex-col gap-2 text-sm">
									<div className="rounded-xl bg-base-200/60 p-2">
										<span className="font-medium">v1.2: New biome types</span>
										<span className="ml-2 text-xs text-base-content/40">Jan 15</span>
									</div>
									<div className="rounded-xl bg-base-200/60 p-2">
										<span className="font-medium">Behind the procedural generation</span>
										<span className="ml-2 text-xs text-base-content/40">Dec 28</span>
									</div>
								</div>
							</div>
						</Card>
					</Reveal>
				</div>
			</Section>

			{/* Questions — above the closing CTA, for the reason noted on /for-users: an FAQ
			    answers what is still standing between a user and the button, so it belongs
			    on the way there. This page argues the economics at length, so its questions
			    lead with take-home and then cover what the argument never reaches — the
			    setup, the one charge, and what publishing here commits you to. Shared with
			    /faq via `content/faq.tsx`. */}
			<Section tint>
				<FAQBlock surface="creators" />
			</Section>

			{/* Closing — untinted, because the bands alternate from the hero down and this one
			    falls on a plain band; see `Section`. */}
			<section>
				<div className="mx-auto max-w-6xl px-6 py-28 text-center">
					<Reveal>
						<Sprig className="mx-auto mb-6 h-14 w-14 text-primary/70" />
						<h2
							style={serif}
							className="text-balance text-4xl font-light leading-tight sm:text-5xl"
						>
							Ready to share your work?
						</h2>
						<p className="mx-auto mt-5 max-w-4xl text-lg leading-relaxed text-base-content/70">
							Anthers is free to use, with no platform cut on what people give you and no hidden
							fees. Publish your work and keep what you earn.
						</p>
						{/* The one limit the page does not argue, because it cannot be argued away:
						    publishing requires Stripe's payout setup, which reaches only the countries
						    Stripe supports for a platform like ours. Said once, above the button rather
						    than in the FAQ alone, so a creator it excludes does not discover it at a
						    release refusal. No country count — the list moves with Stripe. */}
						<p className="mx-auto mt-4 max-w-4xl text-sm leading-relaxed text-base-content/50">
							Publishing asks for a completed Stripe payout setup, which today reaches only the
							countries Stripe supports for a platform like ours. Where you are decides whether you
							can publish yet; it does not stop you from reading, following, or buying.
						</p>
						<div className="mt-8 flex flex-wrap justify-center gap-3">
							<Link
								to={startHref}
								className="btn btn-primary rounded-lg px-7 transition duration-200 motion-safe:hover:-translate-y-0.5"
							>
								Create Your Account
							</Link>
							<a
								href={WIKI_WHAT_YOU_KEEP_URL}
								target="_blank"
								rel="noopener noreferrer"
								className="btn btn-outline rounded-lg border-base-content/20 px-7 transition duration-200 motion-safe:hover:-translate-y-0.5"
							>
								Check Our Math
							</a>
						</div>
					</Reveal>
				</div>
			</section>
		</MeadowDecor>
	);
}

// ─── Local building blocks (page-specific; shared editorial primitives —
//     Section/Eyebrow/H2/Lede/Card — come from @anthers/web-shared/decor/sections) ───

// ─── "The solution" — the interactive economics matrix ───

type Deal = { name: string; creator: string; platform: string; platformNote?: string };
type Line = { label: string; amount: string };
type Combo = { scenario: string; rows: Deal[]; note?: string; breakdown: Line[] };

const ACTIONS = [
	{ key: "purchase", label: "Purchases Your Work" },
	{ key: "badge", label: "Backs You Monthly" },
	{ key: "stream", label: "Streams Your Work" },
] as const;
type ActionKey = (typeof ACTIONS)[number]["key"];

const MEDIA = [
	{ key: "video", label: "Video", icon: <FilmIcon className="h-4 w-4" aria-hidden="true" /> },
	{
		key: "games",
		label: "Games",
		icon: <PuzzlePieceIcon className="h-4 w-4" aria-hidden="true" />,
	},
	{
		key: "music",
		label: "Music",
		icon: <MusicalNoteIcon className="h-4 w-4" aria-hidden="true" />,
	},
	{
		key: "writing",
		label: "Writing",
		icon: <DocumentTextIcon className="h-4 w-4" aria-hidden="true" />,
	},
	{
		key: "merch",
		label: "Merch",
		icon: <ShoppingBagIcon className="h-4 w-4" aria-hidden="true" />,
	},
] as const;
type MediaKey = (typeof MEDIA)[number]["key"];

// Header intro for the per-combo Anthers mini-receipt (below the comparison).
const RECEIPT_INTRO: Record<ActionKey, string> = {
	purchase: "the listed price, itemized",
	badge: "monthly support, itemized",
	stream: "an hour of time, itemized",
};

const CS_NOTE = "funds the charitable programs";
const PASSTHROUGH = "pure passthrough";
const NO_CUT = "no cut";

/** Derived, never typed — read from the published `SALE_TABLE`. */
const SALE_10_2GIB = SALE_TABLE.find((r) => r.label === "game-10-2gib")!;
const SALE_25_PHYSICAL = SALE_TABLE.find((r) => r.label === "merch-25-physical")!;

// A representative engaged fan for the streaming comparison: the Sprout Badge — $6 a
// month to Anthers, $3.00 of it to creators (a $2.00 Time Pool paid by time and a $1.00
// Sticker budget the fan aims by hand) — who streams ~28 hrs/month, the same
// reference streamer the economics doc uses. Everything below is derived, never
// typed: the creator earns the fan's creator money ÷ their hours, per hour — the SAME for
// every medium (equal-time), and independent of resolution (pay is by time, not bytes).
// ⚠️ The per-hour figure counts BOTH creator channels, because a fan who hands out no
// Stickers has their whole budget paid out by time and one who does still sends that
// money to creators — so it is what creators receive from the fan's month, whichever way
// the fan splits it. The rest of that $6 is the at-cost card fee (inside the price since
// 2026-08-03), the fan's storage reserve at cost, and what is left for the charitable
// programs, free access included. Note the per-hour figures fall as they watch more only
// because the same fixed monthly money is spread over more hours — nothing costs more per
// hour.
const STREAM_FAN_SUPPORT = thresholdForBadge("sprout");
const STREAM_FAN_HOURS = 28;
const STREAM_FAN_SPEND = STREAM_FAN_SUPPORT;
const STREAM_FAN_POOL = timePoolFor(STREAM_FAN_SUPPORT);
const STREAM_FAN_CARD = cardFeeDisplay(STREAM_FAN_SPEND);
const STREAM_FAN_TAX = taxServiceFeeDisplay(STREAM_FAN_SPEND);
const perHour = (total: number) => `~$${(total / STREAM_FAN_HOURS).toFixed(2)}`;
const STREAM_HR_PAY = perHour(STREAM_FAN_POOL);
const STREAM_HR_CARD = perHour(STREAM_FAN_CARD);
const STREAM_HR_TAX = perHour(STREAM_FAN_TAX);
const STREAM_HR_FOUNDATION = perHour(
	STREAM_FAN_SPEND - STREAM_FAN_POOL - STREAM_FAN_CARD - STREAM_FAN_TAX,
);
/** "a Sprout fan ($6/mo, ~28 hrs/month)" — the shared preamble for the stream notes. */
const STREAM_FAN = `a Sprout fan (${fmtMoney(STREAM_FAN_SPEND)}/mo to Anthers, ~${STREAM_FAN_HOURS} hrs/month)`;

/**
 * The monthly-support scenario, and the basis every rival row is scaled to.
 *
 * 🚨 **A basis that disagrees with its own numbers is worse than no basis at all**, and
 * this page shipped one: a stray multiplier left behind by a rename made it compute a $2
 * scenario while every sentence around it said $6, including the note telling the user
 * rival figures were all-in take-home at the same $6. Nothing caught it, because a
 * scenario basis is arithmetic rather than a typed figure any scan could see.
 *
 * Two Public Access prices is the editorial choice, so it is written as that rather than
 * as a bare 6 — the figure moves if the price does.
 *
 * ⚠️ **Constant-derived after the rows migration, deliberately**: the whole MATRIX —
 * scenario, rival rows, receipts — is one modeled arrangement whose parts must agree with
 * each other (the incident above), and re-deriving only this page's basis from the fetched
 * rows would split the scenario's arithmetic from its own note mid-page. The direct
 * quotes of the ladder (the pool a fan's support sets) are the part that reads the rows.
 */
const SUPPORT_SPEND = PUBLIC_ACCESS_PRICE * 2;
const BADGE_SPEND = SUPPORT_SPEND;
const BADGE_SPEND_STR = `$${BADGE_SPEND.toFixed(2)}`;
/** The at-cost card fee if this were the fan's ENTIRE monthly charge — the worst case,
 * and what a creator should plan against. A fan who also backs others spreads the fixed
 * $0.30 further and pays you more. */
const BADGE_CARD = cardFeeDisplay(BADGE_SPEND);
const BADGE_CARD_STR = `$${BADGE_CARD.toFixed(2)}`;
const BADGE_TAX = taxServiceFeeDisplay(BADGE_SPEND);
const BADGE_TAX_STR = `$${BADGE_TAX.toFixed(2)}`;
const BADGE_NET_STR = `$${(BADGE_SPEND - BADGE_CARD - BADGE_TAX).toFixed(2)}`;
/** Rival all-in take-home on the same monthly support: list × (1 − cutRate),
 * minus the at-cost card fee unless the rival absorbs processing (as YouTube
 * Memberships and Twitch do). Competitor rates are rough public estimates. */
const rivalBadgeAllIn = (cutRate: number, absorbsProcessing = false) => {
	const afterCut = BADGE_SPEND * (1 - cutRate);
	return `$${(absorbsProcessing ? afterCut : afterCut - BADGE_CARD).toFixed(2)}`;
};
const rivalTakes = (cutRate: number) => `$${(BADGE_SPEND * cutRate).toFixed(2)}`;
const BADGE_SCENARIO = `A fan gives you ${BADGE_SPEND_STR} a month`;
const BADGE_NOTE = `A Badge recurs until the fan changes it, and Anthers takes no cut of it; the only deductions are at-cost payment processing: card processing and, where Stripe Tax calculates sales tax, its 0.5% tax-calculation fee, both going to the processor. The fees are charged once on the fan's WHOLE monthly charge and split pro-rata, so a fan who also backs other creators pays you more, not less. The figure shown is the worst case: this as their entire charge. Rival figures are all-in take-home at the same ${BADGE_SPEND_STR}: their stated cut plus the same card processing everyone pays, except where the rival absorbs it.`;

/** Rival all-in take-home on a sale: list × (1 − cutRate), minus the at-cost card
 * fee unless the rival absorbs processing (as Steam and Apple do — they fold the
 * card cost into their percentage). Competitor rates are rough public estimates. */
const rivalPurchaseAllIn = (price: number, cutRate: number, absorbsProcessing = false) => {
	const afterCut = price * (1 - cutRate);
	if (absorbsProcessing) return `$${afterCut.toFixed(2)}`;
	const card = cardFeeDisplay(price);
	return `$${(afterCut - card).toFixed(2)}`;
};
/** What the rival keeps on that sale — their revenue share, derived from the same two
 * numbers as their take-home above, so the two halves of a row can never disagree.
 * Not one of our figures; several of these land on the same amount as a Time Pool
 * rung by coincidence, which is exactly why it is computed rather than typed. */
const rivalPurchaseCut = (price: number, cutRate: number) => `$${(price * cutRate).toFixed(2)}`;

/** The Anthers row for a combo. `platform` is what Anthers itself receives — the
 * remainder of a fan's support for Anthers on a stream (funds the charitable
 * programs, NOT a platform profit cut); $0 on a sale (the purchase fee was
 * removed 2026-08-03) and on direct support (a pure passthrough). */
const anthers = (creator: string, platform: string, platformNote: string): Deal => ({
	name: "Anthers",
	creator,
	platform,
	platformNote,
});

// The itemized Anthers side, shown as a mini-receipt under each comparison. The
// closing line makes the honest point the comparison table can't: Anthers profit is
// always $0 — what is left funds the charitable programs and the fan's own storage
// reserve, and the card fee goes to the processor. Streaming isn't where Anthers
// competes on pay; the by-time share is small and variable, and the real support
// comes from monthly backing and sales.
const streamReceipt: Line[] = [
	{ label: "To You: Your Share of What the Fan Gives Creators", amount: STREAM_HR_PAY },
	{
		label: "Card Processing: Their Share of the At-Cost Card Fee, to the Processor",
		amount: STREAM_HR_CARD,
	},
	{
		label: "Stripe Tax Service: 0.5% Where It Calculates Tax, to the Processor",
		amount: STREAM_HR_TAX,
	},
	{
		label: "Storage Reserve and Anthers Support: What's Left of Their Support",
		amount: STREAM_HR_FOUNDATION,
	},
	{ label: "Anthers Profit", amount: "$0.00" },
];
/** A sale. `net` is your take-home; the deductions are at-cost payment processing, paid
 * to Stripe. Anthers charges nothing on a purchase (the fee that used to sit here was
 * removed 2026-08-03) and delivery costs nothing (removed 2026-08-12). */
const purchaseReceipt = (net: string, card: string, taxService: string): Line[] => [
	{ label: "To You: the Listed Price, Less the Costs Below", amount: net },
	{ label: "Card Processing: to the Payment Processor", amount: card },
	{
		label: "Stripe Tax Service: 0.5% Where It Calculates Tax, to the Processor",
		amount: taxService,
	},
	{ label: "Delivery: Every Download, on Every Device, Forever", amount: "$0.00" },
	{ label: "Anthers: No Cut, No Profit", amount: "$0.00" },
];
const merchReceipt: Line[] = [
	{
		label: `To You: Your $${SALE_25_PHYSICAL.price} Listed, less the Costs Below`,
		amount: `$${SALE_25_PHYSICAL.creatorReceives}`,
	},
	{
		label: "Card Processing: to the Payment Processor",
		amount: `$${SALE_25_PHYSICAL.cardFee}`,
	},
	{
		label: "Stripe Tax Service: 0.5% Where It Calculates Tax, to the Processor",
		amount: `$${SALE_25_PHYSICAL.taxServiceFee}`,
	},
	{ label: "Anthers: No Cut, No Profit", amount: "$0.00" },
];
const badgeReceipt: Line[] = [
	{ label: "To You: What the Badge Pays, Less the At-Cost Shares", amount: BADGE_NET_STR },
	{ label: "Card Processing: One Fee on the Fan's Whole Monthly Charge", amount: BADGE_CARD_STR },
	{
		label: "Stripe Tax Service: 0.5% Where It Calculates Tax, to the Processor",
		amount: BADGE_TAX_STR,
	},
	{ label: "Anthers: No Cut, No Profit", amount: "$0.00" },
];

/** The Anthers take-home + receipt for a sale, derived from constants: the list price
 * less at-cost payment processing (card processing and, where Stripe Tax calculates
 * tax, its 0.5% tax-calculation fee) — the first download's delivery went with the
 * per-GiB charge, so the work's size no longer enters this at all. Anthers keeps $0
 * (the purchase fee was removed 2026-08-03). */
const anthersPurchase = (price: number): { netStr: string; receipt: Line[] } => {
	const card = cardFeeDisplay(price);
	const taxService = taxServiceFeeDisplay(price);
	const net = Math.round((price - card - taxService) * 100) / 100;
	const fmt = (n: number) => `$${n.toFixed(2)}`;
	return { netStr: fmt(net), receipt: purchaseReceipt(fmt(net), fmt(card), fmt(taxService)) };
};

// Pre-compute the Anthers take-home + receipt for each purchase scenario (the
// MATRIX rows + breakdowns reference these — derived from constants, never typed).
const PURCHASE_VIDEO = anthersPurchase(12);
const PURCHASE_GAMES = anthersPurchase(15);
const PURCHASE_MUSIC = anthersPurchase(10);
const PURCHASE_WRITING = anthersPurchase(8);

// [action][media] → the scenario + who-gets-what + the Anthers breakdown. Anthers
// first. Competitor figures are rough public estimates. `stream` has no `merch`
// entry on purpose — that combo is a joke (see SolutionExplorer).
const MATRIX: Record<ActionKey, Partial<Record<MediaKey, Combo>>> = {
	stream: {
		video: {
			scenario: "A fan watches an hour of your public video",
			rows: [
				anthers(STREAM_HR_PAY, STREAM_HR_FOUNDATION, CS_NOTE),
				{ name: "YouTube (Ads)", creator: "~$0.03", platform: "~$0.03" },
				{ name: "YouTube (Premium)", creator: "~$0.05–0.20", platform: "~55%" },
			],
			note: `${STREAM_FAN} pays a creator about ${STREAM_HR_PAY.replace("~", "")} for an hour of their time, the same for every medium because pay is by time, not bytes, and it climbs with every dollar they give Anthers. Streaming still isn't where Anthers competes; your public page makes your work discoverable and available at cost, with no ads. The real support comes from monthly backing and sales.`,
			breakdown: streamReceipt,
		},
		// Hosted browser builds are served now (`routes/build-delivery.ts`), and a public
		// browser game earns Time Pool minutes by time like any other attended medium
		// (`workEarnsTime` in @anthers/shared/attention) — so this combo has a real
		// public play-hour to price. `stream` has no `merch` entry; that combo is the
		// shirt easter egg (see SolutionExplorer).
		games: {
			scenario: "A fan plays an hour of your public browser game",
			rows: [
				anthers(STREAM_HR_PAY, STREAM_HR_FOUNDATION, CS_NOTE),
				{
					name: "itch.io",
					creator: "$0.00",
					platform: "no per-play pay",
					platformNote: "browser hosting is free; creators earn from sales or donations",
				},
			],
			note: `Pay is by time, so an hour with a browser game earns the same as an hour of video, audio, or writing: ${STREAM_FAN} pays a creator about ${STREAM_HR_PAY.replace("~", "")} for an hour of play, whether or not that visitor spends a cent, and it climbs with every dollar they give Anthers. A downloadable-only game has no browser session to count, so sell it outright or open it behind a Badge.`,
			breakdown: streamReceipt,
		},
		music: {
			scenario: "A fan listens to an hour of your public tracks",
			rows: [
				anthers(STREAM_HR_PAY, STREAM_HR_FOUNDATION, CS_NOTE),
				{ name: "Spotify", creator: "~$0.07", platform: "~30% + labels" },
				{ name: "Apple Music", creator: "~$0.17", platform: "~30% + labels" },
			],
			note: `Honestly: per hour we're in the middle here. Spotify pays roughly $0.07 an hour before a label takes its share, Apple Music about twice that, and Anthers ${STREAM_HR_PAY}, ad-free and paid by time rather than per stream, so an hour of your tracks earns exactly what an hour of video does. We won't pretend streaming is the win; devoted fans pay you through monthly backing and album sales, and we take no cut of either.`,
			breakdown: streamReceipt,
		},
		writing: {
			scenario: "A fan reads your public writing for an hour",
			rows: [
				anthers(STREAM_HR_PAY, STREAM_HR_FOUNDATION, CS_NOTE),
				{ name: "Medium", creator: "~$0.02", platform: "members only" },
				{ name: "Substack", creator: "$0.00", platform: "no per-read pay" },
			],
			note: `Most writing platforms don't pay per-read at all. Anthers pays by time like everything else (about ${STREAM_HR_PAY.replace("~", "")} for an hour with your work), and your public writing stays free to discover, on no charge to you or your reader. Monthly backing and sales are the real support.`,
			breakdown: streamReceipt,
		},
	},
	purchase: {
		video: {
			scenario: "A fan buys your $12 video",
			rows: [
				anthers(PURCHASE_VIDEO.netStr, "$0.00", NO_CUT),
				{
					name: "Gumroad",
					creator: rivalPurchaseAllIn(12, 0.1),
					platform: rivalPurchaseCut(12, 0.1),
				},
				{
					name: "Apple / iTunes",
					creator: rivalPurchaseAllIn(12, 0.3, true),
					platform: rivalPurchaseCut(12, 0.3),
				},
			],
			breakdown: PURCHASE_VIDEO.receipt,
		},
		games: {
			scenario: "A fan buys your $15 game",
			rows: [
				anthers(PURCHASE_GAMES.netStr, "$0.00", NO_CUT),
				{
					name: "itch.io",
					creator: rivalPurchaseAllIn(15, 0.1),
					platform: rivalPurchaseCut(15, 0.1),
					// itch.io's share is the creator's own setting (0–100%); 10% is their default.
					platformNote: "10% is their default; creators set itch.io's share themselves",
				},
				{
					name: "Steam",
					creator: rivalPurchaseAllIn(15, 0.3, true),
					platform: rivalPurchaseCut(15, 0.3),
				},
			],
			breakdown: PURCHASE_GAMES.receipt,
		},
		music: {
			scenario: "A fan buys your $10 album",
			rows: [
				anthers(PURCHASE_MUSIC.netStr, "$0.00", NO_CUT),
				{
					name: "Bandcamp",
					creator: rivalPurchaseAllIn(10, 0.15),
					platform: rivalPurchaseCut(10, 0.15),
				},
				{
					name: "iTunes Store",
					creator: rivalPurchaseAllIn(10, 0.3, true),
					platform: rivalPurchaseCut(10, 0.3),
				},
			],
			breakdown: PURCHASE_MUSIC.receipt,
		},
		writing: {
			scenario: "A fan buys your $8 ebook",
			rows: [
				anthers(PURCHASE_WRITING.netStr, "$0.00", NO_CUT),
				{
					name: "Gumroad",
					creator: rivalPurchaseAllIn(8, 0.1),
					platform: rivalPurchaseCut(8, 0.1),
				},
				{
					name: "Amazon KDP",
					creator: rivalPurchaseAllIn(8, 0.3, true),
					platform: rivalPurchaseCut(8, 0.3),
				},
			],
			breakdown: PURCHASE_WRITING.receipt,
		},
		merch: {
			scenario: "A fan buys your $25 shirt",
			rows: [
				anthers(`$${SALE_25_PHYSICAL.creatorReceives}`, "$0.00", NO_CUT),
				{
					name: "Etsy",
					creator: rivalPurchaseAllIn(25, 0.11),
					platform: rivalPurchaseCut(25, 0.11),
				},
				{
					name: "Gumroad",
					creator: rivalPurchaseAllIn(25, 0.1),
					platform: rivalPurchaseCut(25, 0.1),
				},
			],
			note: "Excludes production and shipping, a real cost on any platform, including Anthers.",
			breakdown: merchReceipt,
		},
	},
	badge: {
		video: {
			scenario: BADGE_SCENARIO,
			rows: [
				anthers(BADGE_NET_STR, "$0.00", PASSTHROUGH),
				{
					name: "YouTube Memberships",
					creator: rivalBadgeAllIn(0.3, true),
					platform: rivalTakes(0.3),
				},
				{ name: "Twitch (sub)", creator: rivalBadgeAllIn(0.5, true), platform: rivalTakes(0.5) },
			],
			note: BADGE_NOTE,
			breakdown: badgeReceipt,
		},
		games: {
			scenario: BADGE_SCENARIO,
			rows: [
				anthers(BADGE_NET_STR, "$0.00", PASSTHROUGH),
				{ name: "Patreon", creator: rivalBadgeAllIn(0.1), platform: rivalTakes(0.1) },
				{ name: "Ko-fi", creator: rivalBadgeAllIn(0.05), platform: rivalTakes(0.05) },
			],
			note: BADGE_NOTE,
			breakdown: badgeReceipt,
		},
		music: {
			scenario: BADGE_SCENARIO,
			rows: [
				anthers(BADGE_NET_STR, "$0.00", PASSTHROUGH),
				{ name: "Patreon", creator: rivalBadgeAllIn(0.1), platform: rivalTakes(0.1) },
				{
					name: "Bandcamp (subscription)",
					creator: rivalBadgeAllIn(0.15),
					platform: rivalTakes(0.15),
				},
			],
			note: BADGE_NOTE,
			breakdown: badgeReceipt,
		},
		writing: {
			scenario: BADGE_SCENARIO,
			rows: [
				anthers(BADGE_NET_STR, "$0.00", PASSTHROUGH),
				{ name: "Substack", creator: rivalBadgeAllIn(0.1), platform: rivalTakes(0.1) },
				{ name: "Patreon", creator: rivalBadgeAllIn(0.1), platform: rivalTakes(0.1) },
			],
			note: BADGE_NOTE,
			breakdown: badgeReceipt,
		},
		merch: {
			scenario: BADGE_SCENARIO,
			rows: [
				anthers(BADGE_NET_STR, "$0.00", PASSTHROUGH),
				{ name: "Patreon", creator: rivalBadgeAllIn(0.1), platform: rivalTakes(0.1) },
				{ name: "Buy Me a Coffee", creator: rivalBadgeAllIn(0.05), platform: rivalTakes(0.05) },
			],
			note: `${BADGE_NOTE} Monthly support backs you, not one thing you made: whatever you turn out next is already covered.`,
			breakdown: badgeReceipt,
		},
	},
};

/** The interactive heart of "the solution": pick how a fan supports you (purchase /
 * monthly support / stream) and the medium, and see exactly what reaches the creator vs.
 * the platform on Anthers and elsewhere. Leads with purchase — the categorical 0%-cut
 * win. Scenario assumptions are stated in-card; figures are estimates and Anthers'
 * profit is $0 on every one. */
function SolutionExplorer() {
	const [action, setAction] = useState<ActionKey>("purchase");
	const [media, setMedia] = useState<MediaKey>("video");
	const combo = MATRIX[action][media];

	return (
		<Card className="mx-auto max-w-3xl min-w-0 text-left">
			<p className="mb-3 text-xs font-semibold uppercase tracking-[0.18em] text-base-content/45">
				When a user…
			</p>
			{/* How the fan supports you — completes "When a user…" */}
			<fieldset className="m-0 min-w-0 border-0 p-0">
				<legend className="sr-only">How a user supports you</legend>
				<div className="flex flex-wrap gap-2">
					{ACTIONS.map((a) => {
						const selected = a.key === action;
						return (
							<button
								key={a.key}
								type="button"
								onClick={() => setAction(a.key)}
								aria-pressed={selected}
								className={
									selected
										? "rounded-full bg-primary px-4 py-1.5 text-sm font-medium text-primary-content shadow-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
										: "rounded-full bg-base-200 px-4 py-1.5 text-sm text-base-content/70 transition-colors hover:bg-base-300 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
								}
							>
								{a.label}
							</button>
						);
					})}
				</div>
			</fieldset>
			{/* …and what kind of work it is */}
			<fieldset className="m-0 mt-3 min-w-0 border-0 p-0">
				<legend className="sr-only">Kind of work</legend>
				<div className="flex flex-wrap gap-1.5">
					{MEDIA.map((m) => {
						const selected = m.key === media;
						return (
							<button
								key={m.key}
								type="button"
								onClick={() => setMedia(m.key)}
								aria-pressed={selected}
								className={
									selected
										? "flex items-center gap-1.5 rounded-full bg-primary/15 px-3 py-1 text-sm font-medium text-primary transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
										: "flex items-center gap-1.5 rounded-full px-3 py-1 text-sm text-base-content/60 transition-colors hover:bg-base-content/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
								}
							>
								{m.icon}
								{m.label}
							</button>
						);
					})}
				</div>
			</fieldset>

			<div className="mt-6" aria-live="polite">
				{combo ? (
					<>
						<p className="mb-4 text-sm text-base-content/60">
							<span className="font-medium text-base-content/90">{combo.scenario}.</span> Here's
							where the money goes:
						</p>
						<div className="max-w-full overflow-x-auto rounded-2xl border border-base-content/10">
							<table className="table table-sm min-w-[440px]">
								<thead>
									<tr className="border-base-content/10 bg-base-200/40">
										<th scope="col" style={serif} className="font-medium">
											Platform
										</th>
										<th scope="col" style={serif} className="text-right font-medium">
											To the Creator
										</th>
										<th scope="col" style={serif} className="text-right font-medium">
											To the Platform
										</th>
									</tr>
								</thead>
								<tbody>
									{combo.rows.map((r) => {
										const isAnthers = r.name === "Anthers";
										return (
											<tr
												key={r.name}
												className={
													isAnthers
														? "border-base-content/10 bg-primary/10 font-semibold"
														: "border-base-content/10"
												}
											>
												<td>{r.name}</td>
												<td
													className={
														isAnthers
															? "text-right text-primary"
															: "text-right text-base-content/70"
													}
												>
													{r.creator}
												</td>
												<td className={isAnthers ? "text-right" : "text-right text-error"}>
													<span className={isAnthers ? "text-base-content/70 font-normal" : ""}>
														{r.platform}
													</span>
													{r.platformNote && (
														<span className="block text-xs font-normal text-base-content/45">
															{r.platformNote}
														</span>
													)}
												</td>
											</tr>
										);
									})}
								</tbody>
							</table>
						</div>
						{combo.note && (
							<p className="mt-3 text-sm leading-relaxed text-base-content/55">{combo.note}</p>
						)}
						{/* The honest Anthers breakdown — the comparison's "to the Platform" funds free
							access and the charitable programs, not profit; this itemizes where the rest
							goes and lands on the line the table can't show: Anthers profit is always $0. */}
						<div className="mt-4 rounded-2xl border border-base-content/10 bg-base-200/40 p-4">
							<p className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-primary/70">
								On Anthers: {RECEIPT_INTRO[action]} (Anthers profit: $0)
							</p>
							<dl className="flex flex-col gap-1.5 text-sm">
								{combo.breakdown.map((line) => {
									const isProfit = line.label === "Anthers Profit";
									return (
										<div
											key={line.label}
											className={
												isProfit
													? "mt-1 flex items-baseline justify-between gap-3 border-t border-base-content/10 pt-2 font-medium"
													: "flex items-baseline justify-between gap-3"
											}
										>
											<span className={isProfit ? "text-base-content/80" : "text-base-content/60"}>
												{line.label}
											</span>
											<span
												className={
													isProfit
														? "shrink-0 font-mono tabular-nums text-primary"
														: "shrink-0 font-mono tabular-nums text-base-content/70"
												}
											>
												{line.amount}
											</span>
										</div>
									);
								})}
							</dl>
						</div>
					</>
				) : (
					/* Easter egg: you can't stream merch. */
					<div className="flex flex-col items-center gap-2 rounded-2xl bg-base-200/60 px-6 py-12 text-center">
						<span className="text-3xl" aria-hidden="true">
							👕
						</span>
						<p style={serif} className="text-lg font-medium">
							Hey, you wouldn't download a shirt.
						</p>
						<p className="max-w-sm text-sm text-base-content/55">
							You can't stream merch. Try{" "}
							<button
								type="button"
								onClick={() => setAction("purchase")}
								className="font-medium text-primary underline decoration-primary/40 underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
							>
								Purchases
							</button>
							, or pick another medium.
						</p>
					</div>
				)}
			</div>

			<p className="mt-5 border-t border-base-content/10 pt-3 text-xs leading-relaxed text-base-content/45">
				Anthers never takes a profit. On a sale, the only deductions from your listed price are
				at-cost payment processing: card processing and, where Stripe Tax calculates sales tax, its
				0.5% tax-calculation fee, both paid to Stripe and never to Anthers. Delivery costs nothing
				however large the work or however often it is downloaded. On a stream, whatever is left of a
				fan's support for Anthers after the creators, the storage reserve, and those fees funds the
				charitable programs, free access included. Anthers keeps none of what a fan gives you
				directly; only at-cost payment processing comes out. Scenario figures are illustrative;
				competitor rates are rough public estimates, all-in take-home at the same list price.
			</p>
		</Card>
	);
}

/** A medium card in "every kind of creative work" grid. */
function MediaCard({
	icon,
	title,
	description,
	features,
}: {
	icon: React.ReactNode;
	title: string;
	description: string;
	features: string[];
}) {
	return (
		<Card className="h-full transition duration-300 motion-safe:hover:-translate-y-1 hover:shadow-md">
			<div className="mb-3 flex items-center gap-3">
				<div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
					{icon}
				</div>
				<h3 style={serif} className="text-lg font-medium">
					{title}
				</h3>
			</div>
			<p className="mb-3 text-sm leading-relaxed text-base-content/65">{description}</p>
			<ul className="flex flex-col gap-1.5 text-xs text-base-content/60">
				{features.map((f) => (
					<li key={f} className="flex items-center gap-1.5">
						<CheckIcon className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
						{f}
					</li>
				))}
			</ul>
		</Card>
	);
}

/** A point beside the pricing receipt. */
function PricePoint({
	icon,
	title,
	children,
}: {
	icon: React.ReactNode;
	title: string;
	children: React.ReactNode;
}) {
	return (
		<div className="flex gap-3">
			<div className="mt-0.5 shrink-0 text-primary">{icon}</div>
			<div>
				<h3 className="text-sm font-semibold">{title}</h3>
				<p className="text-sm leading-relaxed text-base-content/60">{children}</p>
			</div>
		</div>
	);
}

/** A label + amount line in the example receipt. */
function ReceiptLine({
	label,
	amount,
	bold,
	accent,
}: {
	label: string;
	amount: string;
	bold?: boolean;
	accent?: boolean;
}) {
	return (
		<div
			className={
				bold
					? "flex justify-between gap-4 font-semibold"
					: "flex justify-between gap-4 text-base-content/70"
			}
		>
			<span>{label}</span>
			<span className={accent ? "font-mono tabular-nums text-primary" : "font-mono tabular-nums"}>
				{amount}
			</span>
		</div>
	);
}

/**
 * A pricing-model card (Free / Badge Access / Fixed Price).
 *
 * ⚠️ Said "Free / PWYW / Fixed" until 2026-08-16, when a grep found it. A docstring naming
 * a mechanism we do not have is the kind of stale prose a scan of published copy cannot
 * reach, so the comment sweep is where this class of defect is caught.
 */
function PricingOption({ title, children }: { title: string; children: React.ReactNode }) {
	return (
		<Card className="text-center h-full transition duration-300 motion-safe:hover:-translate-y-1 hover:shadow-md">
			<h3
				style={serif}
				className="mb-2 inline-block rounded-full bg-primary/10 px-4 py-1 text-sm font-medium text-primary"
			>
				{title}
			</h3>
			<p className="text-sm leading-relaxed text-base-content/65">{children}</p>
		</Card>
	);
}

/** A feature in the "everything you need" grid. */
function Feature({
	icon,
	title,
	description,
}: {
	icon: React.ReactNode;
	title: string;
	description: string;
}) {
	return (
		<div className="flex gap-4">
			<div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
				{icon}
			</div>
			<div>
				<h3 style={serif} className="mb-1 text-base font-medium">
					{title}
				</h3>
				<p className="text-sm leading-relaxed text-base-content/65">{description}</p>
			</div>
		</div>
	);
}
