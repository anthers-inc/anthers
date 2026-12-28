// SPDX-License-Identifier: Apache-2.0
//
// The For Users marketing page — the production Meadow design (ported from the
// Meadow design-lab reference, since removed; see git history). Airy editorial
// forest-green over a soft-yellow accent, Fraunces display serif over Nunito Sans.
// Renders inside the shared LoggedOutLayout (site nav + footer); the shared
// <MeadowDecor> supplies the pollen surface, woven climbing side vines, and grassy
// flowered floor around the content.
//
// The page is sequenced as TWO products, not three ways: direct creator support first
// (monthly giving + purchases, no platform cut — the wedge), the Anthers commons second
// (what goes to Anthers funds free public content via the Time Pool and lifts the
// user's own Public Access limit).
//
// 🚨 **The creator ask leads and Public Access follows it, and reordering that back is a
// product decision rather than a layout one.** Support for Anthers buys Public Access and
// nothing else, and early visitors arrive at the invitation of a creator who is already
// here: with few creators there is little Public Access to want yet, so the commons is not
// the tip of the funnel. Lead with *support the creators you love, and Anthers takes no
// cut, so you pay less and they make more*.
//
// 🚨 **There is one gate primitive and it points only at creators**, so a Work is gated by
// its creator or it is Public Access, with no Badge threshold in between. A Badge is
// **standing, not entitlement**. What supporting Anthers buys is the *lifted Public Access
// limit* (at the Public Access price, whole) and a *larger Time Pool* for the creators you
// spend time with (linearly, at every level). Write the ladder as what your giving does,
// never as what you get to see — the wiki's *How Anthers Talks About Itself* § The Words, "Anthers' Badges".
//
// ⚠️ And the free tier is bounded: FREE_PUBLIC_ACCESS_HOURS a month. The wiki's *How Anthers Talks About Itself* makes
// co-presence mandatory — "free forever" without the limit beside it reads as unlimited,
// and the limit is the whole reason to start giving. Never write streaming as unmetered.
//
// All numbers derive from the support model. Anthers' Badges sit at $3–$12 a month given
// to Anthers (Root–Blossom, "+" beyond); ⚠️ a level is an amount and never a count of
// anything, because there is no unit for it to count.
//
// Motion: content fades up on load (the hero and the first section after it) and as it
// scrolls into view (the rest), via the shared <Reveal>; content cards get a gentle hover
// lift (`card-lift`).
// Both are motion-safe — a visitor who prefers reduced motion sees neither.

import { FREE_PUBLIC_ACCESS_HOURS } from "@anthers/shared/public-access";
import { BrandGlyph } from "@anthers/web-shared/decor/BrandGlyph";
import { Sprig } from "@anthers/web-shared/decor/LineArt";
import { MeadowDecor } from "@anthers/web-shared/decor/MeadowDecor";
import { Reveal } from "@anthers/web-shared/decor/Reveal";
import { Card, Eyebrow, H2, Lede, Section, SignpostCard } from "@anthers/web-shared/decor/sections";
import { BADGE_LADDER, BadgeMark, PurchaseExample } from "@anthers/web-shared/economics";
import { FONTS } from "@anthers/web-shared/fonts";
import { usePageTitle } from "@anthers/web-shared/page-title";
import { Link } from "@anthers/web-shared/router";
import { FAQBlock } from "../components/ui/FAQ";
import { useAnthersLadder } from "../lib/anthers-ladder";
import { WIKI_WHAT_YOU_GIVE_URL } from "../lib/wiki";

const serif = { fontFamily: FONTS.fraunces };

// Shared hover/press affordance for the primary CTA buttons (motion-safe lift).
const ctaMotion = "transition duration-200 motion-safe:hover:-translate-y-0.5";

export default function ForUsersPage() {
	usePageTitle("For Users");
	// The seeded ladder, for the prices this page quotes the user: the entry price and
	// the pool a fan's support sets. Constants stand in until the fetch lands; what is
	// quoted is a claim about the ladder, so the rows own it.
	const { rungs, publicAccessPrice } = useAnthersLadder();

	return (
		<MeadowDecor floor={false} style={{ fontFamily: FONTS.nunito }}>
			{/* Hero — fades up on load in three staggered beats. */}
			<header className="bg-base-200/70">
				<div className="mx-auto max-w-5xl px-6 pt-24 pb-20 text-center">
					<Reveal>
						<Sprig className="mx-auto mb-5 h-11 w-11 text-primary/60" />
						<p className="mb-5 text-xs font-semibold uppercase tracking-[0.22em] text-primary">
							For the Players, Listeners, Viewers, Readers, &amp; Fans
						</p>
						<h1
							style={serif}
							className="text-balance text-5xl font-light leading-[1.05] tracking-tight sm:text-7xl"
						>
							Our creative garden,
							<br />
							<em className="font-medium text-primary not-italic">
								where we can all grow together
							</em>
						</h1>
					</Reveal>
					<Reveal delay={150}>
						<p className="text-justify [text-align-last:center] mx-auto mt-8 max-w-4xl text-lg leading-relaxed text-base-content/75">
							Anthers is a nonprofit creative garden for everyone: a place for videos, games, music,
							writing, crafts, services, and more, all on an open-source, ad-free platform. A
							harmonious ecosystem where we can all nurture a creative internet worth loving again.
						</p>
						<p className="text-justify [text-align-last:center] mx-auto mt-4 max-w-4xl text-lg leading-relaxed text-base-content/75">
							Here, your relationship with the creators and content you love belongs to you. Not to
							advertisers, data brokers, or billionaire edgelords. This is the place where we open
							the gates, and let you and the artists and artisans who inspire you be free.
						</p>
						<p className="text-justify [text-align-last:center] mx-auto mt-4 max-w-4xl text-lg leading-relaxed text-base-content/75">
							No ads, ever. No shareholders, ever. Just freedom to see and be seen, to listen and be
							heard, and to understand and be understood.
						</p>
					</Reveal>
					<Reveal delay={300}>
						<div className="mt-9 flex flex-wrap justify-center gap-3">
							{/* 🚨 /signup is the one signup door, so this button goes nowhere else. It is
							    where a user picks a handle or brings their Bluesky identity, and it puts the
							    creator picker in front of a new account, which is the thing this page leads
							    with. The sentence below has to stay true of what that page asks for. */}
							<Link to="/signup" className={`btn btn-primary rounded-lg px-8 ${ctaMotion}`}>
								Start Exploring
							</Link>
						</div>
						<p className="mx-auto mt-6 max-w-xl text-sm text-base-content/50">
							Signing up is free: no card, no trial, nothing to cancel. What's free stays free
							forever: every account downloads freely and streams {FREE_PUBLIC_ACCESS_HOURS} hours
							of Public Access a month. You pay nothing until you choose to: backing a creator,
							buying something they made, or supporting Anthers itself.
						</p>
						<BrandGlyph
							name="divider-botanical"
							className="-mb-20 -mt-5 h-24 w-52 text-primary/45"
						/>
					</Reveal>
				</div>
			</header>

			{/* How it works — two products, direct creator support first. Eager: the hero
			    fills the first screen, so this heading sits just under the fold and the
			    observer would leave its top padding showing as blank space. */}
			<Section>
				<Reveal eager>
					<Eyebrow>How it works</Eyebrow>
					<H2>Support the creators you love, and grow the garden for all</H2>
					<Lede>
						Anthers is where you back the people whose work you love. Give a creator a{" "}
						<strong className="font-semibold text-base-content/80">monthly amount</strong>, or buy
						something they made outright; Anthers takes no cut of either one. You pay less and they
						keep more, which is most of the reason this place exists.
					</Lede>
					<Lede>
						The rest of it is that everything a creator leaves ungated starts{" "}
						<strong className="font-semibold text-base-content/80">free</strong>, with no ads or
						strings attached. We believe creative and informative media is a common good, and should
						be available to the community with no obligations or ulterior motives. So a monthly
						amount points one of two ways:
					</Lede>
					<div className="my-6 grid gap-8 text-left sm:grid-cols-2">
						<Reveal delay={0} className="h-full">
							<SignpostCard step="1" title="Support Creators" tone="creator">
								Directing a monthly amount to a creator does the following:
								<ul>
									<li>Send that creator your support with no platform cut</li>
									<li>Open that creator's gated work, priced at a monthly level they set</li>
									<li>Hold that creator's Badges for as long as you keep giving</li>
								</ul>
								And remember: whether you back a creator monthly or buy from them directly, Anthers
								takes no cut of it. The price you see is the price you pay, and sales tax is the
								only thing ever added.
							</SignpostCard>
						</Reveal>
						<Reveal delay={110} className="h-full">
							<SignpostCard step="2" title="Support Anthers" tone="anthers">
								Giving Anthers a monthly amount (entirely optional, and separate from anything you
								give a creator) does the following:
								<ul>
									<li>Increase the pool of money distributed to creators you spend time with</li>
									<li>Fund Anthers' charitable programs (free public access included) for all</li>
								</ul>
								${publicAccessPrice} a month also lifts your monthly Public Access limit, so you can
								watch, read, listen, and play as much as you like. As you give more, you'll grow
								your
								<strong className="font-semibold text-base-content/85"> Anthers Badge</strong>, from
								Root all the way to Blossom, and "+" beyond it, a mark of what your giving does, not
								a key to anything. Nothing on Anthers is ever gated behind it.
							</SignpostCard>
						</Reveal>
					</div>
					<p className="mx-auto mt-4 max-w-4xl text-lg leading-relaxed text-base-content/65">
						No matter where you direct it each month, you can rest assured that you're supporting
						amazing creators and free public access to their work. No shareholders, no advertisers,
						no data brokers. Every dollar goes to one of three places: the real people who make what
						you love, at-cost payment processing (card processing and, where Stripe Tax calculates
						tax, its 0.5% tax-calculation fee), or what's left, which funds Anthers' charitable
						programs, free access included.
					</p>
					<p className="mx-auto mt-4 max-w-4xl text-lg leading-relaxed text-base-content/65">
						Still curious about where exactly it all goes? Read the wiki's{" "}
						<a
							href={WIKI_WHAT_YOU_GIVE_URL}
							target="_blank"
							rel="noopener noreferrer"
							className="link text-primary decoration-primary/40"
						>
							What You Give, and Where It Goes
						</a>
						.
					</p>
				</Reveal>
			</Section>

			{/* Support creators directly — the wedge, and the tip of the funnel */}
			<Section tint>
				<Reveal>
					<Eyebrow>Support creators directly</Eyebrow>
					<H2>When you pay a creator, that's what they keep; only the card cost comes out</H2>
					<Lede>
						We all deserve a way to support the people we love without tossing more money onto a
						pile for some Fortune 500 company. Our favorite video platforms choke us with ads and
						give creators crumbs even if we start paying. Our favorite game stores take 30% of every
						sale. Our favorite music apps pay less than a cent per stream. The problem is
						straightforward: these are for-profit companies. It doesn't{" "}
						<em className="not-italic underline decoration-primary/40">have</em> to be like that.
					</Lede>
					<p className="mx-auto mt-4 max-w-4xl text-lg leading-relaxed text-base-content/65">
						On Anthers there are two ways to back a creator directly, and Anthers keeps none of
						either:
					</p>
				</Reveal>
				<div className="mx-auto mt-10 grid max-w-4xl gap-6 text-left md:grid-cols-2">
					<Reveal delay={0} className="h-full">
						<Card className="card-lift h-full">
							<h3 style={serif} className="mb-3 text-xl font-medium">
								🌱&nbsp; Back them monthly
							</h3>
							<p className="text-sm leading-relaxed text-base-content/70">
								Pick an amount and give it to a creator every month; whatever you like, changed
								whenever you like. Anthers takes no cut of it (no fee, no skim), and it keeps going
								until you change it. It is also how you unlock that creator's own gated content.
							</p>
						</Card>
					</Reveal>
					<Reveal delay={110} className="h-full">
						<Card className="card-lift h-full">
							<h3 style={serif} className="mb-3 text-xl font-medium">
								🎁&nbsp; Buy their work
							</h3>
							<p className="text-sm leading-relaxed text-base-content/70">
								Buy a game, an album, a book, a print (even merch or a service), and it's yours to
								keep. You pay the listed price plus your state's sales tax, and nothing else.
								Anthers keeps none of it: the one thing that comes out of that price is card
								processing, at cost. Downloading it again, on any device, costs nothing.
							</p>
						</Card>
					</Reveal>
				</div>
				<Reveal delay={120} className="mx-auto mt-10 block max-w-3xl">
					<PurchaseExample />
				</Reveal>
				<Reveal>
					<p
						style={serif}
						className="mt-12 text-balance text-2xl font-light leading-snug text-primary sm:text-3xl"
					>
						0% cut. Not a cent of it is ours; the costs in the price are at-cost payment processing:
						card processing and, where Stripe Tax calculates tax, its 0.5% tax-calculation fee, both
						paid to the processor. That's why Anthers is a nonprofit: it's not about us.
					</p>
				</Reveal>
			</Section>

			{/* The Anthers commons — free floor + support for Anthers + Time Pool.
			    Second, deliberately: see the resequencing note in the page header. */}
			<Section>
				<Reveal>
					<Eyebrow>The Anthers commons</Eyebrow>
					<H2>A garden that stays free for everyone</H2>
					<Lede>
						Everything above is between you and a creator. This part is the ground it grows in, and
						you are never asked to pay for it: every account downloads without a meter (no allowance
						to run out of, no data cap, no per-gigabyte charge, on as many devices as you like) and
						streams {FREE_PUBLIC_ACCESS_HOURS} hours of Public Access a month, free forever. This
						isn't a trial or a trick (we're a nonprofit; there's little incentive for either); it's
						an attempt to fulfill what we believe is a common right: for everyone to share and
						experience creativity and community with their neighbors around the world.
					</Lede>
					<p className="mx-auto mt-4 max-w-4xl text-lg leading-relaxed text-base-content/65">
						If you want more time than that, or simply want to help keep it free for everyone else,
						${publicAccessPrice} a month to Anthers lifts that limit for as long as you keep it up.
						Half of it goes to the{" "}
						<strong className="font-semibold text-base-content/80">Time Pool</strong> for the time
						people spend with their public work; the rest, after the card cost, funds the charitable
						programs that keep it free. Give more and your hours are worth more to the people you
						spend them with. The more the garden fills in, the further each dollar reaches.
					</p>
				</Reveal>
				<div className="mx-auto mt-12 grid max-w-4xl gap-6 text-left md:grid-cols-2">
					<Reveal delay={0} className="h-full">
						<Card className="card-lift h-full">
							<h3 style={serif} className="mb-3 text-xl font-medium">
								🌿&nbsp; How free stays free
							</h3>
							<p className="text-sm leading-relaxed text-base-content/70">
								On most of the internet, advertisers own the roads and make you the product. Here, a
								free user still pays the creators they spend time with; their small Time Pool is
								covered as free access, from a pool that everything given to Anthers supports. When
								the load is shared, mountains diffuse into pebbles, and we all get a healthier
								internet for it.
							</p>
						</Card>
					</Reveal>
					<Reveal delay={110} className="h-full">
						<Card className="card-lift h-full">
							<h3 style={serif} className="mb-3 text-xl font-medium">
								🎋&nbsp; What supporting Anthers adds
							</h3>
							<ul className="flex flex-col gap-2.5 text-sm">
								<FreeItem yes>
									Public Access with no monthly limit, from ${publicAccessPrice} a month.
								</FreeItem>
								<FreeItem yes>
									A bigger Time Pool, so the same hour of your time pays the creator more.
								</FreeItem>
								<FreeItem yes>
									A Badge on your profile, Root to Blossom, that says you hold the garden open.
								</FreeItem>
							</ul>
							<p className="mt-4 border-t border-base-content/10 pt-3 text-xs leading-relaxed text-base-content/70">
								{/* The ladder's range is a claim about the seeded rungs, so it reads the
								    rows — bottom rung through top — rather than the constants. A not-yet-
								    seeded answer renders nothing rather than a made-up range. */}
								{rungs.length > 0 &&
									`The Badges run $${rungs[0].threshold} to $${rungs[rungs.length - 1].threshold} a month, and "+" beyond. `}
								Supporting Anthers is separate from supporting a creator directly: one keeps the
								commons free, the other reaches a creator with no cut taken.
							</p>
						</Card>
					</Reveal>
				</div>
				<div className="mx-auto mt-14 grid max-w-4xl grid-cols-2 gap-6 md:grid-cols-4">
					{BADGE_LADDER.map((b, i) => (
						<Reveal key={b.name} delay={i * 90}>
							<div className="relative text-center">
								<div className="relative mx-auto mb-3 flex h-24 w-24 items-center justify-center">
									<BadgeMark
										shape={b.shape}
										color={b.color}
										emblem={b.emblem}
										label={`${b.name} badge`}
										clipId={`for-users-badge-${b.name}`}
										size="h-24 w-24"
									/>
								</div>
								<h3 style={serif} className="text-lg font-medium">
									{b.name}
								</h3>
								<p className="mt-0.5 font-mono text-xs text-primary">{b.threshold}</p>
								<p className="mt-0.5 text-[11px] text-base-content/45">a month to Anthers</p>
								{i < BADGE_LADDER.length - 1 && (
									<span className="pointer-events-none absolute -right-3 top-8 hidden text-base-content/25 md:block">
										→
									</span>
								)}
							</div>
						</Reveal>
					))}
				</div>
			</Section>

			{/* Questions — before the closing CTA rather than after it, deliberately. An FAQ
			    is the last set of objections standing between a user and the button, so it
			    belongs on the way to the button; putting it below would make the accordions
			    the final thing on the page and leave the CTA stranded above them. The
			    questions themselves live in `content/faq.tsx` and are shared with /faq. */}
			<Section tint>
				<FAQBlock surface="users" />
			</Section>

			{/* Closing — untinted, because the bands alternate from the hero down and this is
			    the sixth. Tinting it to bookend the page would put two tinted bands together
			    with the FAQ above, which reads as one band; see `Section`. */}
			<section>
				<div className="mx-auto max-w-6xl px-6 py-28 text-center">
					<Reveal>
						<Sprig className="mx-auto mb-6 h-14 w-14 text-primary/70" />
						<h2
							style={serif}
							className="text-balance text-4xl font-light leading-tight sm:text-5xl"
						>
							Plant something worth growing
						</h2>
						{/*
						 * 🚨 **"a card is only ever needed when you decide to back someone" was here, and
						 * an absolute is what broke it.** Adult work opened on 2026-08-28 and a card is
						 * now also read to verify adulthood — a `SetupIntent`, so nothing is charged and
						 * nothing reaches a statement, but a card all the same. The claim foreclosed a
						 * space the platform then built in.
						 *
						 * ⭐ **The hero paragraph on this same page survived, and the difference is the
						 * rule worth keeping.** It says *"you'll only ever be asked **to pay**"* — an
						 * event, still exactly true, because no money moves for verification. This one
						 * said *"a **card** is only ever needed"* — a foreclosure, false the moment a
						 * second reason to want a card existed. **State what happens, not what never
						 * will.** The absolutes ("only ever", "no", "never") are the ones that go stale.
						 *
						 * ⚠️ Deliberately says nothing about the Adult rung. It is invisible by default,
						 * and a general marketing page naming it would undo that for a caveat almost no
						 * user here needs. The fact is disclosed where somebody actually meets it: the
						 * Settings panel opens the card field at the moment they opt in, and `/parents`
						 * spells out the whole check.
						 */}
						<p className="mx-auto mt-5 max-w-4xl text-lg leading-relaxed text-base-content/70">
							Support the creators you love, on terms you can see and trust. A free account is the
							whole of it, and you're only ever asked to pay when you decide to back someone.{" "}
							{FREE_PUBLIC_ACCESS_HOURS} hours of Public Access a month, free forever. No ads, no
							data brokers, nothing to cancel.
						</p>
						<div className="mt-8 flex flex-wrap justify-center gap-3">
							{/* /signup for the same reason as the hero CTA — see the note there. */}
							<Link to="/signup" className={`btn btn-primary rounded-lg px-7 ${ctaMotion}`}>
								Start Exploring
							</Link>
						</div>
					</Reveal>
				</div>
			</section>
		</MeadowDecor>
	);
}

// ─── Local building blocks ───

/** A ✓ / – line in the "What supporting Anthers adds" list. */
function FreeItem({ yes, children }: { yes?: boolean; children: React.ReactNode }) {
	return (
		<li className="flex gap-2.5">
			<span
				className={`mt-0.5 shrink-0 font-semibold ${yes ? "text-primary" : "text-base-content/30"}`}
			>
				{yes ? "✓" : "–"}
			</span>
			<span className="text-base-content/70">{children}</span>
		</li>
	);
}
