// SPDX-License-Identifier: Apache-2.0
//
// The "Anthers vs itch.io" comparison page — restyled into the Meadow design.
// Airy editorial forest-green, Fraunces display serif over Nunito Sans. The route
// wraps this page in <MeadowDecor> (pollen + woven side vines), so this file only
// styles the content: a tinted hero header, alternating Section bands, rounded
// cards, and the feature-comparison table.
//
// Every money figure here derives from SALE_TABLE. The restyle preserved the copy
// verbatim, which is how three hand-typed $9.40s rode through it; the sale figures
// are read from the model now, and the buyer's first download is no longer a
// deduction anywhere (retired 2026-08-12 with the per-GiB charge).

import { CARD_FLAT, CARD_RATE } from "@anthers/shared/constants";
import { SALE_TABLE } from "@anthers/shared/figures";
import { useAuth } from "@anthers/web-shared/auth";
import { BrandGlyph } from "@anthers/web-shared/decor/BrandGlyph";
import { Sprig } from "@anthers/web-shared/decor/LineArt";
import { Reveal } from "@anthers/web-shared/decor/Reveal";
import { Card, Eyebrow, H2, Lede, Section } from "@anthers/web-shared/decor/sections";
import { FONTS } from "@anthers/web-shared/fonts";
import { usePageTitle } from "@anthers/web-shared/page-title";
import { Link } from "@anthers/web-shared/router";
import {
	ArrowPathIcon,
	ChartBarIcon,
	CurrencyDollarIcon,
	DocumentTextIcon,
	EyeIcon,
	FilmIcon,
	GlobeAltIcon,
	LockOpenIcon,
	MusicalNoteIcon,
	PuzzlePieceIcon,
	UserGroupIcon,
} from "@heroicons/react/24/outline";
import { creatorUrl } from "../lib/creator";

const serif = { fontFamily: FONTS.fraunces };

/**
 * The $10 sale both receipts are built from — derived, never typed. A hand-typed $9.40
 * sat on this page in three places for months, and survived the sweep that retired the
 * charge it was built from.
 *
 * itch.io's column quotes the same `cardFee` on purpose: every platform pays the same
 * card cost, and the wiki's *How Anthers Talks About Itself* § Comparisons requires all-in against all-in. Only their
 * revenue share is theirs.
 */
const GAME_10 = SALE_TABLE.find((r) => r.label === "game-10-1gib")!;
const ITCH_SHARE = (Number(GAME_10.price) * 0.1).toFixed(2);
const ITCH_RECEIVES = (
	Number(GAME_10.price) -
	Number(ITCH_SHARE) -
	Number(GAME_10.cardFee)
).toFixed(2);

export default function CompareItchPage() {
	usePageTitle("Compared to itch.io");
	const { isAuthenticated } = useAuth();

	return (
		<div>
			{/* Hero */}
			<header className="bg-base-200/70">
				<div className="mx-auto max-w-5xl px-6 pt-24 pb-20 text-center">
					<Reveal>
						<Sprig className="mx-auto mb-5 h-11 w-11 text-primary/60" />
						<p className="mb-5 text-xs font-semibold uppercase tracking-[0.22em] text-primary">
							Anthers vs itch.io
						</p>
						<h1
							style={serif}
							className="text-balance text-5xl font-light leading-[1.05] tracking-tight sm:text-7xl"
						>
							Love itch.io?
							<br />
							<em className="font-medium text-primary not-italic">You'll feel right at home.</em>
						</h1>
					</Reveal>
					<Reveal delay={150}>
						<p className="mx-auto mt-8 max-w-4xl text-lg leading-relaxed text-base-content/75">
							itch.io is a beloved platform that's done more for indie creators than almost anyone.
							Anthers builds on that same spirit (creator-first economics, open publishing) and
							extends it with multi-media support, transparent pricing, and data portability.
						</p>
					</Reveal>
					<Reveal delay={300}>
						<div className="mt-9 flex flex-wrap justify-center gap-3">
							<Link
								to={isAuthenticated ? "/dashboard" : "/signup"}
								className="btn btn-primary rounded-full px-8"
							>
								Try Anthers Free
							</Link>
						</div>
						<BrandGlyph
							name="divider-botanical"
							className="-mb-20 -mt-5 h-24 w-52 text-primary/45"
						/>
					</Reveal>
				</div>
			</header>

			{/* Respectful positioning */}
			<Section>
				<Reveal>
					<Eyebrow>Shared roots</Eyebrow>
					<H2>Standing on the shoulders of a great platform</H2>
					<Lede>
						itch.io pioneered creator-friendly game distribution. They proved that a platform could
						put creators first: open publishing, flexible revenue sharing, customizable pages, and a
						vibrant community of game jams. Millions of indie games have found their audience
						because itch.io exists.
					</Lede>
					<p className="mx-auto mt-6 max-w-4xl text-lg leading-relaxed text-base-content/65">
						Anthers aims to carry that mission forward and expand it. We believe no platform should
						take a cut of a creator's earnings, that every medium a creator works in deserves
						support, and that identity and data should genuinely belong to them. If itch.io is the
						place that showed the world what indie game distribution could be, Anthers is our
						attempt to build the next chapter: games, videos, music, and writing all in one place.
					</p>
				</Reveal>
			</Section>

			{/* Key differences */}
			<Section tint>
				<Reveal>
					<Eyebrow>The difference</Eyebrow>
					<H2>What Anthers does differently</H2>
				</Reveal>
				<div className="mx-auto mt-14 grid max-w-5xl gap-x-12 gap-y-10 text-left md:grid-cols-2">
					<Reveal delay={0}>
						<DiffCard
							icon={<CurrencyDollarIcon className="h-6 w-6" />}
							title="0% platform fee, no revenue share"
							description={`itch.io defaults to a 10% revenue share (which creators set themselves, anywhere from 0% to 100%). Anthers never takes a percentage at all. The only deductions from your price are at-cost costs paid to a third party: card processing and, where Stripe Tax calculates sales tax, its 0.5% tax-calculation fee, itemized in full. On a $${GAME_10.price} game that is $${GAME_10.creatorReceives} at worst to you, whatever the download size.`}
						/>
					</Reveal>
					<Reveal delay={100}>
						<DiffCard
							icon={<GlobeAltIcon className="h-6 w-6" />}
							title="One home for every medium"
							description="itch.io is built around downloadable projects: soundtracks, books, and comics ship as files to download. If you make videos or podcasts, or want an audience to watch and listen in place, you need separate platforms. Anthers gives you one profile, one audience, and one URL for everything you create: games, devlogs, soundtracks, essays, and more."
						/>
					</Reveal>
					<Reveal delay={200}>
						<DiffCard
							icon={<EyeIcon className="h-6 w-6" />}
							title="Transparent, itemized pricing"
							description="On itch.io, the platform's share is deducted from your sale. On Anthers there is no platform share at all; the only deductions are at-cost payment processing (card processing and, where Stripe Tax calculates sales tax, its 0.5% tax-calculation fee), itemized. Buyers see exactly where their money goes."
						/>
					</Reveal>
					<Reveal delay={300}>
						<DiffCard
							icon={<LockOpenIcon className="h-6 w-6" />}
							title="Open, and Yours to Leave"
							description="The whole platform is open source under the Apache-2.0 license, and you can download everything you've made in one click. Hosting with Anthers is meant to be a convenience, never a requirement. You sign up with an identity on the AT Protocol (one Anthers issues you, or one you already have), and each work you release gets a public listing in a repository you own, readable by anyone's software whether or not Anthers is still here."
						/>
					</Reveal>
					<Reveal delay={400}>
						<DiffCard
							icon={<UserGroupIcon className="h-6 w-6" />}
							title="Subscription Model That Funds Creators"
							description="Beyond individual sales, Anthers offers a subscription pool: half of what subscribers give Anthers (the Time Pool) is distributed to creators by time spent across what people play, watch, read, and listen to, and the rest, after the card cost, funds the charitable programs. It rewards engagement, not just transactions."
						/>
					</Reveal>
					<Reveal delay={500}>
						<DiffCard
							icon={<ChartBarIcon className="h-6 w-6" />}
							title="Unified Creator Dashboard"
							description="Manage all your projects, posts, analytics, and audience from one place. itch.io's dashboard is focused on game sales and analytics. Anthers' dashboard covers your entire creative output (games, posts, audio, video), with follow and feed mechanics built in."
						/>
					</Reveal>
				</div>
			</Section>

			{/* Revenue comparison */}
			<Section>
				<Reveal>
					<Eyebrow>The economics</Eyebrow>
					<H2>Keep more of what you earn</H2>
					<Lede>
						itch.io's revenue sharing is flexible; creators can set their own rate, even down to 0%.
						But the default is 10%, and many creators leave it there. Anthers takes a fundamentally
						different approach: no percentage ever comes off your price. The only deductions are
						at-cost payment processing — card processing and, where Stripe Tax calculates sales tax,
						its 0.5% tax-calculation fee — itemized on the receipts below.
					</Lede>
				</Reveal>
				<div className="mx-auto mt-12 grid max-w-4xl gap-6 text-left md:grid-cols-2">
					{/* itch.io receipt */}
					<Reveal delay={0} className="h-full">
						<Card className="h-full">
							<h3 style={serif} className="mb-1 text-lg font-medium">
								itch.io
							</h3>
							<p className="mb-4 text-xs text-base-content/45">$10 game sale (default 10% share)</p>
							<div className="flex flex-col gap-2 text-sm">
								<ReceiptLine label="Sale price" amount={`$${GAME_10.price}`} />
								<ReceiptLine label="itch.io share (10%)" amount={`-$${ITCH_SHARE}`} negative />
								<ReceiptLine label="Payment processing" amount={`-$${GAME_10.cardFee}`} negative />
								<div className="my-1 border-t border-base-content/10" />
								<ReceiptLine label="Creator receives" amount={`$${ITCH_RECEIVES}`} bold />
							</div>
							<p className="mt-3 text-xs text-base-content/45">
								Creators can set their share to 0%, but the default is 10%.
							</p>
						</Card>
					</Reveal>

					{/* Anthers receipt */}
					<Reveal delay={110} className="h-full">
						<Card className="ring-1 ring-primary/20 h-full">
							<h3 style={serif} className="mb-1 text-lg font-medium">
								Anthers
							</h3>
							<p className="mb-4 text-xs text-base-content/45">$10 game sale (0% platform fee)</p>
							<div className="flex flex-col gap-2 text-sm">
								<ReceiptLine label="Sale price" amount={`$${GAME_10.price}`} />
								<ReceiptLine label="Anthers share" amount="-$0.00" />
								<ReceiptLine
									label={`Card processing (${(CARD_RATE * 100).toFixed(1)}% + $${CARD_FLAT.toFixed(2)})`}
									amount={`-$${GAME_10.cardFee}`}
									negative
								/>
								<ReceiptLine
									label="Stripe tax service (0.5% where it calculates tax)"
									amount={`-$${GAME_10.taxServiceFee}`}
									negative
								/>
								<ReceiptLine label="Delivery (unlimited, any size)" amount="$0.00" />
								<div className="my-1 border-t border-base-content/10" />
								<ReceiptLine label="Creator receives" amount={`$${GAME_10.creatorReceives}`} bold />
							</div>
							<p className="mt-3 text-xs text-base-content/45">
								Anthers keeps nothing. The deductions are card processing and, where Stripe Tax
								calculates sales tax, its 0.5% tax-calculation fee, both paid to a third party.
								Downloads are free at any size, on any number of devices, forever. The buyer pays{" "}
								{"$"}
								{GAME_10.price}, plus any applicable tax.
							</p>
						</Card>
					</Reveal>
				</div>
			</Section>

			{/* Multi-media */}
			<Section tint>
				<Reveal>
					<Eyebrow>Every medium</Eyebrow>
					<H2>More than a game marketplace</H2>
					<Lede>
						itch.io is a fantastic game marketplace. Anthers is a home for every kind of creative
						work. If you make games <em>and</em> music, if you write devlogs <em>and</em> record
						podcasts, you don't need four platforms. You need one.
					</Lede>
				</Reveal>
				<div className="mt-14 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
					<Reveal delay={0} className="h-full">
						<MediaCard
							icon={<PuzzlePieceIcon className="h-7 w-7" />}
							title="Games"
							supported="both"
						/>
					</Reveal>
					<Reveal delay={100} className="h-full">
						<MediaCard icon={<FilmIcon className="h-7 w-7" />} title="Video" supported="anthers" />
					</Reveal>
					<Reveal delay={200} className="h-full">
						<MediaCard
							icon={<MusicalNoteIcon className="h-7 w-7" />}
							title="Audio (Hosted to Stream)"
							supported="anthers"
						/>
					</Reveal>
					<Reveal delay={300} className="h-full">
						<MediaCard
							icon={<DocumentTextIcon className="h-7 w-7" />}
							title="Writing (a Built-in Reader)"
							supported="anthers"
						/>
					</Reveal>
				</div>
			</Section>

			{/* Feature comparison table */}
			<Section>
				<Reveal>
					<Eyebrow>Side by side</Eyebrow>
					<H2>Feature by feature</H2>
				</Reveal>
				<Reveal>
					<Card className="mx-auto mt-12 max-w-3xl overflow-x-auto">
						<table className="table">
							<thead>
								<tr className="border-base-content/10">
									<th style={serif} className="font-medium">
										Feature
									</th>
									<th style={serif} className="text-center font-medium">
										Anthers
									</th>
									<th style={serif} className="text-center font-medium">
										itch.io
									</th>
								</tr>
							</thead>
							<tbody>
								<CompRow feature="Game hosting & downloads" anthers patreon />
								{/* ⚠️ Anthers frames a web build the creator hosts elsewhere; itch.io hosts the
								    build itself. Serving web builds is planned, not built. */}
								<CompRow feature="HTML5 games hosted on the platform" patreon />
								<CompRow feature="Browser games embedded from your own host" anthers />
								{/* Customizable project pages are not built: `page_config` is written and read
								    by nothing. */}
								<CompRow feature="Customizable project pages" patreon />
								<CompRow feature="Reviews & comments" anthers patreon />
								<CompRow feature="Devlogs & posts" anthers patreon />
								<CompRow feature="Video hosting" anthers />
								{/* itch.io carries soundtracks, books and comics as downloadable classifications,
								    per its creator FAQ, so the ✓ here can only claim the in-place experience. */}
								<CompRow feature="Audio & music streaming in place" anthers />
								<CompRow feature="Reading long-form writing in place" anthers />
								<CompRow feature="Unified creator profile" anthers patreon />
								<CompRow feature="Follow & feed system" anthers patreon />
								<CompRow feature="0% platform fee (always)" anthers />
								<CompRow feature="Adjustable revenue share" patreon />
								<CompRow feature="Transparent itemized fees" anthers />
								<CompRow feature="Subscription pool model" anthers />
								{/* ⚠️ Names the identity because every account is one: signup either puts an
								    AT Protocol identity on Anthers' own server, which its holder can take
								    elsewhere, or builds the account on a Bluesky identity somebody already
								    holds. */}
								<CompRow feature="An AT Protocol identity you own" anthers />
								<CompRow feature="Desktop client" patreon />
								{/* 🚨 Ours was checked here until 2026-08-16 and **we have never had it**.
								    `resolvePurchase` charges the stored `access.price` and the checkout call
								    sends no amount at all, so there is nothing a buyer could pay more with.
								    itch genuinely does have it, so the row stays and the ✓ moves — the wiki's *How Anthers Talks About Itself*
								    § Comparisons requires conceding where we lose, and deleting the row
								    would concede by omission.
								*/}
								<CompRow feature="Pay-what-you-want pricing" patreon />
								<CompRow feature="Creator analytics" anthers patreon />
								<CompRow feature="Bundles" patreon />
							</tbody>
						</table>
					</Card>
				</Reveal>
				<Reveal>
					<p className="mx-auto mt-6 max-w-xl text-xs leading-relaxed text-base-content/45">
						itch.io has a mature, established feature set built over more than a decade. Some
						Anthers features listed above are actively in development. We're building in the open
						and shipping fast.
					</p>
				</Reveal>
			</Section>

			{/* Data portability */}
			<Section tint>
				<Reveal>
					<Eyebrow>Ownership</Eyebrow>
					<H2>Your identity, your data, your choice</H2>
					<Lede>
						itch.io is a great place to publish, but leaving a platform usually means leaving your
						work behind. Anthers is open source, and everything you make is one click from a file on
						your own machine.
					</Lede>
				</Reveal>
				<div className="mx-auto mt-14 grid max-w-4xl gap-8 text-left sm:grid-cols-3">
					{/*
					 * ⚠️ **This section has been wrong in both directions, which is why it carries a
					 * note.** It once claimed content was "stored as ATProto records" and identity was
					 * "a portable DID you truly own" when neither shipped; it was corrected to a
					 * federation-is-coming framing, and that correction then outlived its own truth —
					 * signup issues a DID whose holder can take it, and releasing a work publishes a
					 * listing into their repository.
					 *
					 * 🚨 **The line that must never come back is the one about CONTENT.** A work
					 * itself never becomes a record and no schema Anthers publishes can carry one — a
					 * repository is a log every consumer downloads in full. The listing is a record;
					 * the work it points at is not, and saying otherwise is the conflation this
					 * note forbids.
					 */}
					<Reveal delay={0}>
						<PortabilityPoint
							icon={<ArrowPathIcon className="h-6 w-6" />}
							title="Take Your Work with You"
						>
							One button in Settings and you get a file with everything you've made: works, posts,
							purchases, the lot. Today, not eventually.
						</PortabilityPoint>
					</Reveal>
					<Reveal delay={110}>
						<PortabilityPoint icon={<LockOpenIcon className="h-6 w-6" />} title="Open Source">
							The whole platform is open source under the Apache-2.0 license, and every version
							published stays available to anybody who wants to run it. Hosting with us is meant to
							be a convenience rather than a requirement.
						</PortabilityPoint>
					</Reveal>
					<Reveal delay={220}>
						<PortabilityPoint icon={<GlobeAltIcon className="h-6 w-6" />} title="On the Network">
							Your identity is an AT Protocol one, and each work you release gets a public listing
							in a repository you own, so other people's software can read your catalog without
							asking us. Running your own server is the part we haven't built yet, and we'd rather
							say so.
						</PortabilityPoint>
					</Reveal>
				</div>
			</Section>

			{/* Import */}
			<Section>
				<Reveal>
					<Eyebrow>Come on over</Eyebrow>
					<H2>Bring your itch.io projects with you</H2>
					<Lede>
						An importer that brings an itch.io catalog across in one step is planned and not built
						yet, so for now a project comes over by hand. You don't have to choose one or the other;
						publish on both, and let your audience find you wherever they prefer.
					</Lede>
				</Reveal>
				<Reveal delay={120}>
					<div className="mt-9 flex flex-wrap justify-center gap-3">
						<Link
							to={isAuthenticated ? creatorUrl("/works/new") : "/signup"}
							className="btn btn-primary rounded-full px-7"
						>
							{isAuthenticated ? "Add a Work" : "Get Started"}
						</Link>
						<Link
							to="/for-creators"
							className="btn btn-outline rounded-full border-base-content/20 px-7"
						>
							Learn More About Anthers
						</Link>
					</div>
				</Reveal>
			</Section>

			{/* Closing */}
			<section className="bg-base-200/70">
				<div className="mx-auto max-w-6xl px-6 py-28 text-center">
					<Reveal>
						<Sprig className="mx-auto mb-6 h-14 w-14 text-primary/70" />
						<h2
							style={serif}
							className="text-balance text-4xl font-light leading-tight sm:text-5xl"
						>
							Ready to try something new?
						</h2>
						<p className="mx-auto mt-5 max-w-4xl text-lg leading-relaxed text-base-content/70">
							Anthers is free to use, and takes a 0% cut of your sales: a ${GAME_10.price} game
							returns ${GAME_10.creatorReceives} to you whatever its size, the rest being card
							processing, at cost. If you love itch.io, you'll love what comes next.
						</p>
						<div className="mt-8 flex flex-wrap justify-center gap-3">
							<Link
								to={isAuthenticated ? "/dashboard" : "/signup"}
								className="btn btn-primary rounded-full px-7"
							>
								Create Your Account
							</Link>
						</div>
					</Reveal>
				</div>
			</section>
		</div>
	);
}

// ─── Local building blocks (page-specific; shared editorial primitives —
//     Section/Eyebrow/H2/Lede/Card — come from @anthers/web-shared/decor/sections) ───

/** An icon + heading + body point in the "what Anthers does differently" grid. */
function DiffCard({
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

/** A label + amount line in a comparison receipt. */
function ReceiptLine({
	label,
	amount,
	bold,
	negative,
}: {
	label: string;
	amount: string;
	bold?: boolean;
	negative?: boolean;
}) {
	return (
		<div className={`flex justify-between ${bold ? "font-semibold" : "text-base-content/70"}`}>
			<span>{label}</span>
			<span className={`font-mono tabular-nums ${negative ? "text-error" : ""}`}>{amount}</span>
		</div>
	);
}

/** A medium card in the "more than a game marketplace" grid. */
function MediaCard({
	icon,
	title,
	supported,
}: {
	icon: React.ReactNode;
	title: string;
	supported: "both" | "anthers";
}) {
	return (
		<Card className="text-center card-lift h-full">
			<div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-full bg-primary/10 text-primary">
				{icon}
			</div>
			<h3 style={serif} className="mb-2 text-base font-medium">
				{title}
			</h3>
			{supported === "both" ? (
				<p className="text-xs text-base-content/55">
					<span className="text-primary">✓</span> Anthers & <span className="text-primary">✓</span>{" "}
					itch.io
				</p>
			) : (
				<p className="text-xs text-base-content/55">
					<span className="text-primary">✓</span> Anthers only
				</p>
			)}
		</Card>
	);
}

/** A ✓/– row in the feature-comparison table (`patreon` = the itch.io column). */
function CompRow({
	feature,
	anthers,
	patreon,
}: {
	feature: string;
	anthers?: boolean;
	patreon?: boolean;
}) {
	const check = <span className="font-bold text-primary">✓</span>;
	const dash = <span className="text-base-content/20">—</span>;
	return (
		<tr className="border-base-content/10">
			<td>{feature}</td>
			<td className="bg-primary/5 text-center">{anthers ? check : dash}</td>
			<td className="text-center">{patreon ? check : dash}</td>
		</tr>
	);
}

/** An icon + heading + body point in the data-portability trio. */
function PortabilityPoint({
	icon,
	title,
	children,
}: {
	icon: React.ReactNode;
	title: string;
	children: React.ReactNode;
}) {
	return (
		<div>
			<div className="mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-primary">
				{icon}
			</div>
			<h3 style={serif} className="mb-2 text-lg font-medium">
				{title}
			</h3>
			<p className="text-sm leading-relaxed text-base-content/70">{children}</p>
		</div>
	);
}
