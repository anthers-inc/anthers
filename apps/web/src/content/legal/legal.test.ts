// SPDX-License-Identifier: Apache-2.0
/**
 * The legal documents are published PENDING, and this is the guard on that.
 *
 * These pages were deliberately unbuilt for a week because a policy describing
 * features that don't exist is a misrepresentation the moment it is published. They
 * are servable now only because they carry **no effective date** and say plainly that
 * they are not in force — Parker's call, 2026-08-10: publish pending, date them once
 * the outstanding legal review clears.
 *
 * So `effectiveDate` is the single field that turns a draft into a representation
 * people can rely on, and the failure mode is somebody filling it in because the copy
 * looks finished — which is precisely the hazard the vault's DO-NOT-PUBLISH banner
 * named, one layer along.
 *
 * **If this test fails, do not "fix" it by updating the expectation.** It failing
 * means someone dated a document. That is either a real decision (in which case delete
 * the assertion, deliberately, in the same commit that made the decision) or an
 * accident (in which case the test just did its job).
 */
import { describe, expect, it } from "bun:test";
import { LEGAL_DOCUMENTS } from "./index.js";

const CREATOR_TERMS_TEXT = () => LEGAL_DOCUMENTS["creator-terms"].blocks.join("\n");

describe("published legal documents", () => {
	it("🚨 carries no effective date — they are pending, not in force", () => {
		for (const [slug, doc] of Object.entries(LEGAL_DOCUMENTS)) {
			expect(`${slug}:${doc.effectiveDate}`).toBe(`${slug}:null`);
		}
	});

	it("serves the three documents the app links to", () => {
		expect(Object.keys(LEGAL_DOCUMENTS).sort()).toEqual(["creator-terms", "privacy", "terms"]);
	});

	it("carries no drafting apparatus", () => {
		// These were an abridgement of a vault specification until 2026-09-02, and that
		// specification carried `NOT YET BUILT` markers, a DO-NOT-PUBLISH banner and a
		// "Notes for us" section. The vault copies are gone and this file is canonical, so
		// nothing should reintroduce any of it — a user meeting a marker is being told we
		// knew the document was untrue and published it anyway.
		for (const doc of Object.values(LEGAL_DOCUMENTS)) {
			const text = doc.blocks.join("\n");
			expect(text).not.toContain("NOT YET BUILT");
			expect(text).not.toContain("DO NOT PUBLISH");
			expect(text).not.toContain("Notes for us");
			expect(text).not.toContain("⚠️");
		}
	});

	it("🚨 promises no storage exemption for Public Access work", () => {
		/*
		 * A retired promise is worse in an instrument than anywhere else, because a user
		 * can act on it and then hold us to it.
		 *
		 * The Creator Terms told creators that "anything you release as Public Access does
		 * not count against your storage at all" — a deliberate commons incentive, retired
		 * on 2026-08-30 and **never implemented at any point**: `estimateStorageCost` has no
		 * such parameter and the cost job has always summed every asset on a creator's
		 * works. It was retired because its cost is set by how much creators choose to
		 * store, which modeled out at the edge of what the charitable budget could carry and
		 * breached it as soon as library sizes were doubled.
		 *
		 * It survived in the vault copy until the vault copy was retired, and it is exactly
		 * the sentence somebody would restore from a backup while "restoring the full text".
		 */
		const text = CREATOR_TERMS_TEXT();
		expect(text).not.toContain("does not count against your storage");
		expect(text.toLowerCase()).not.toMatch(/public access[^.]{0,80}storage[^.]{0,40}free/);
	});

	it('never says "watch-time" — a minute is a minute across four media', () => {
		/*
		 * 🚨 The equal-time principle, enforced where it is most likely to be broken.
		 *
		 * The privacy policy's own sentence enumerates *"play, watch, read, or listen"*
		 * and then, until 2026-08-12, called the result **watch-time** — naming one medium
		 * as the unit for a platform that hosts four, in the same breath as listing them.
		 * The wiki's *How Anthers Talks About Itself* made the same mistake and worse: it blessed the term while citing this
		 * principle as its authority.
		 *
		 * Nothing errors when copy drifts back, which is why this is a test rather than a
		 * style note. "watch-hour" is caught too — the free allowance is hours of Public
		 * Access, drawn down by reading and playing exactly as by watching.
		 */
		for (const doc of Object.values(LEGAL_DOCUMENTS)) {
			const text = doc.blocks.join("\n").toLowerCase();
			expect(text).not.toContain("watch-time");
			expect(text).not.toContain("watch time");
			expect(text).not.toContain("watch-hour");
		}
	});

	it("🚨 names every outside party that receives something about a user", () => {
		/*
		 * The disclosure list is the whole point of a privacy policy, and it is the part
		 * that goes stale silently — a recipient is added in code and nobody edits prose.
		 *
		 * 🚨 **The Canadian Centre for Child Protection is here because it was missing for
		 * three days while the scan was live.** The vault copy had the paragraph, under a
		 * `NOT YET BUILT` marker; the serving layer strips marked copy; so shipping the
		 * scanner published nothing, and the policy named four providers while a fifth
		 * party was receiving a hash of every uploaded image. **A marker withholding a
		 * disclosure is worse than a marker annotating a draft**, and nothing failed.
		 *
		 * The National Center for Missing & Exploited Children receives far more than a hash:
		 * a report carries the account's registration details, session network information
		 * and payment identifiers. It went unnamed here while the reporting route existed.
		 */
		const text = LEGAL_DOCUMENTS.privacy.blocks.join("\n");
		for (const recipient of [
			"Cloudflare",
			"DigitalOcean",
			"Stripe",
			"Resend",
			"Canadian Centre for Child Protection",
			"National Center for Missing & Exploited Children",
		]) {
			expect(text, `${recipient} receives user data and the policy must name it`).toContain(
				recipient,
			);
		}
	});

	it("⭐ names the media the scan does not reach, for exactly as long as that is true", () => {
		/*
		 * The other half of the recipient assertion, pointed the other way, and it has
		 * already done its job once: the claim used to read *"Video and audio are not
		 * covered"* and this test is what forced it to be widened when keyframe sampling
		 * landed rather than leaving the policy telling people less than we do.
		 *
		 * ⚠️ **A disclosure that under-claims is not safe by default.** It describes a
		 * platform that examines less than this one does, and somebody reading it to decide
		 * whether to upload here is being told something untrue in the cautious direction.
		 * Audio is the live gap now — a perceptual image hash has nothing to say about a
		 * sound — and when that changes, this line changes with it.
		 */
		const text = LEGAL_DOCUMENTS.privacy.blocks.join("\n");
		expect(text).toContain("Audio is not covered");
	});

	it("🚨 discloses the transient cross-Work cookie limitation on anthers.run", () => {
		/*
		 * Serving a creator's browser build ourselves means every file of it goes through
		 * the access-checked route — and it means creator code runs on a site Anthers
		 * operates, which is a disclosure obligation even though the session never
		 * crosses there.
		 *
		 * 🚨 **This test exists because the disclosure must not ride on the policy's own
		 * revision cycle.** Parker folded the duty into the web-build hosting task
		 * (2026-10-06) for exactly the reason the Centre went unnamed for three days: a
		 * disclosure that waits on somebody remembering is a disclosure that does not
		 * happen. Until the Public Suffix List entry for `anthers.run` files and
		 * propagates, creator code on one Work's subdomain can set a `.anthers.run`
		 * cookie readable by another Work's build — a tracking vector between Works, not
		 * an account or save boundary — and the policy has to say so for as long as it
		 * is true.
		 *
		 * ⚠️ **Removing this assertion is closing the limitation, not tidying the test.**
		 * When the entry propagates and the limitation is gone, the disclosure changes in
		 * the same commit that can prove it; until then these sentences stay.
		 */
		const text = LEGAL_DOCUMENTS.privacy.blocks.join("\n");
		expect(text).toContain("anthers.run");
		expect(text).toContain("tracking vector between Works");
		expect(text).toContain("session never reaches `anthers.run`");
	});

	it("🚨 states the anthers.run boundary as planned design beside truthful save behavior", () => {
		/*
		 * The disclosure above must never be the only thing the policy says about
		 * `anthers.run`, and it must never claim `anthers.run` is serving in production
		 * before `BUILD_ORIGIN_SUFFIX` and the domain exist. Session isolation and
		 * per-request access checks belong to the design whenever it opens; saves do NOT
		 * unconditionally stay on the device, because `work_saves` syncs cloud saves for
		 * accounts holding a paid Anthers Badge (`workMedia.ts` and `HostedEmbed.tsx`).
		 * If the serving or save design changes again, these assertions fail before it
		 * ships rather than letting the policy drift quietly.
		 */
		const text = LEGAL_DOCUMENTS.privacy.blocks.join("\n");
		expect(text).toContain("When hosted browser builds open on a separate origin");
		expect(text).toContain("not enabled in production yet");
		expect(text).toContain("never sent to a different site");
		expect(text).toContain("signed, per-request check");
		expect(text).toContain("paid Anthers Badge");
		expect(text).toContain("stores a copy of your save data on Anthers' servers");
		expect(text).not.toContain("three facts about it are permanent");
		expect(text).not.toContain("A game's saves stay on your device");
		expect(text).not.toContain("there is nothing we hold about you for any build to read");
		expect(text).not.toContain("its files are served from a subdomain of `anthers.run`");
	});

	it("🚨 describes confirmed sign-in cancellation of deletion, not sign-in as cancel", () => {
		/*
		 * `requestDeletion` revokes every session, and the OAuth callback now refuses to
		 * mint one for a row with `deletionRequestedAt` set until the person confirms at
		 * `/auth/cancel-deletion` (`routes/deletion-confirmation.ts`). "Signing back in is
		 * all it takes" would tell somebody that merely authenticating at their identity
		 * server wipes their scheduled deletion.
		 */
		const text = LEGAL_DOCUMENTS.privacy.blocks.join("\n");
		expect(text).toContain(
			"shows a warning that signing in cancels the scheduled deletion and asks you to confirm",
		);
		expect(text).toContain(
			"Confirming cancels the deletion and signs you in, while declining leaves the deletion scheduled and does not sign you in",
		);
		expect(text.toLowerCase()).not.toContain("signing back in is all it takes");
	});

	it("🚨 never describes an emailed code as a way to sign in to an existing account", () => {
		const text = LEGAL_DOCUMENTS.privacy.blocks.join("\n");
		expect(text).not.toContain("sign in by email");
		expect(text).not.toContain("A sign-in code, briefly");
		expect(text).not.toContain("**Sign-in codes:**");
		expect(text).toContain("never signs an existing account in");
	});

	it("🚨 points viewing ranges to /support's Time & Activity and tells the truth about traffic rows", () => {
		/*
		 * `Time & Activity` and `Activity Details` live on `SupportPage.tsx` at `/support`;
		 * `/settings?tab=time` redirects there. And traffic is real rows: `traffic_events`
		 * stores `session_id` until `pruneTraffic` rolls whole days older than
		 * `TRAFFIC_RAW_RETENTION_DAYS` into `traffic_daily` (`day, path, referrer_source,
		 * device, views, sessions`) and deletes the raw rows.
		 */
		const text = LEGAL_DOCUMENTS.privacy.blocks.join("\n");
		expect(text).toContain("[your support page](/support)");
		expect(text).toContain("Time & Activity");
		expect(text).not.toContain("is in [your settings](/settings)");
		expect(text).not.toContain("your own activity in settings");
		expect(text).not.toContain("nothing was ever recorded");
		expect(text).not.toContain("leaving only page-level totals behind");
		expect(text).not.toContain("Those things never leave your device");
		expect(text).toContain("sent with page-view beacons to Anthers");
	});

	it("🚨 states only traffic_daily's own rollup columns and promises no Discover card counts", () => {
		/*
		 * `traffic_daily` has only `views` and `sessions` (over `day, path, referrer_source,
		 * device`) — there are no card columns in it (`packages/db/src/schema/analytics.ts`).
		 * And Discover card shown/clicked analytics are not a live creator surface
		 * (`trackCardDisplay` has no mounted caller today), so neither the retention
		 * paragraph nor *What creators can see* may promise them.
		 */
		const text = LEGAL_DOCUMENTS.privacy.blocks.join("\n");
		expect(text).toContain(
			"daily totals by page path, referrer source category, and device class, counting views and distinct sessions within that day",
		);
		expect(text).not.toContain("shown and clicked");
		expect(text).not.toContain("shown or clicked");
		expect(text).not.toContain("cards on Discover");
	});

	it("🚨 names both live adult-access paths without claiming Anthers checks an ID", () => {
		/*
		 * `enableAdultAccess` accepts completed Stripe payout standing
		 * (`payout_standing`: Connect onboarding complete and payouts enabled) OR a
		 * credit-funded card. Neither is an ID check by Anthers.
		 */
		const text = LEGAL_DOCUMENTS.privacy.blocks.join("\n");
		expect(text).not.toContain("the only way we check");
		expect(text).toContain("Stripe Connect account with completed onboarding and payouts enabled");
		expect(text).toContain("**credit**-funded");
		expect(text).toContain("Anthers never checks an identity document or a date of birth");
	});

	it("keeps the revised Privacy paragraphs free of em dashes and en dashes", () => {
		const markers = [
			"**A verification code for signup, briefly.**",
			"**What you view, and for how long.**",
			"**If you turn on Adult work, how we check.**",
			"**No analytics service, and nothing about your browsing",
			"**When you browse Anthers, we keep no profile of you.**",
			"Creators receive analytics about their own work:",
			"**A creator's browser build is not one of our service providers",
			"We also store a few things in your browser rather than on our servers",
			"**When hosted browser builds open on a separate origin",
			"- **Your Anthers session never reaches `anthers.run`.**",
			"**The separate origin has one planned limitation",
			"**Signup verification codes:**",
			"Deleting is **scheduled, not instant**:",
			"Signing in happens at your identity server:",
		];
		const privacy = LEGAL_DOCUMENTS.privacy.blocks;
		for (const marker of markers) {
			const block = privacy.find((b) => b.includes(marker));
			expect(block, `missing Privacy block starting with ${marker}`).toBeDefined();
			expect(block).not.toContain("—");
			expect(block).not.toContain("–");
		}
	});

	it("🚨 tells users and creators that child sexual abuse material is reported", () => {
		/*
		 * Reporting is a federal duty, and the terms are where a person is told the rules they
		 * agreed to. Terms that only said nothing may "sexualize minors" left the duty and what
		 * follows from it — the report and the year-long preservation — unstated.
		 */
		for (const slug of ["terms", "creator-terms"]) {
			const text = LEGAL_DOCUMENTS[slug].blocks.join("\n");
			expect(text, `${slug} must say the material is reported`).toContain(
				"National Center for Missing & Exploited Children",
			);
			expect(text, `${slug} must say the material is preserved`).toContain("preserved");
		}
	});

	it("🚨 states the credits rule the release gate enforces", () => {
		/*
		 * `work-release.ts` refuses a Work with no Created credit, and the credits
		 * vocabulary is Created and Generated. The Terms are where a creator is told
		 * why, and the section that used to carry a one-line placeholder for it was
		 * the hole this policy was written into. If the gate stays and this copy goes,
		 * a creator meets a refusal with no rule to read; if the copy stays and the
		 * gate goes, the instrument promises enforcement the code does not perform.
		 */
		const text = CREATOR_TERMS_TEXT();
		expect(text).toContain("at least one has to name a human");
		expect(text).toContain("Tick **Created**");
		expect(text).toContain("tick **Generated**");
		expect(text).toContain("We do not run AI detection");
	});

	it("🚨 says a legal hold postpones deletion, wherever deletion is promised", () => {
		/*
		 * `eraseAccount` defers an account under hold, because destroying preserved records is
		 * a federal crime. A policy promising deletion after seven days without saying so would
		 * be promising something the code refuses, and a 2258A(h) hold arrives with every report.
		 */
		const privacy = LEGAL_DOCUMENTS.privacy.blocks;
		const section = (heading: string) => {
			const start = privacy.indexOf(`## ${heading}`);
			expect(start, `no "${heading}" section`).toBeGreaterThan(-1);
			const end = privacy.findIndex((block, i) => i > start && block.startsWith("## "));
			return privacy.slice(start, end === -1 ? undefined : end).join("\n");
		};
		expect(section("How long we keep it")).toContain("A legal hold suspends every period above");
		expect(section("What happens when you delete your account")).toContain(
			"A legal hold is the one thing that postpones a deletion",
		);
	});

	it("describes the customer record every checkout creates and the opt-in card save", () => {
		/*
		 * The 2026-11-13 posture: every checkout creates or reuses a Stripe Customer, the
		 * billing address is saved to it, and a card is kept only when the buyer ticks the
		 * box. These assertions are the policy half of the code change; the old sentences
		 * promised the opposite and must not creep back.
		 */
		const text = LEGAL_DOCUMENTS.privacy.blocks.join("\n");
		expect(text).toContain("A Stripe customer record is created for every checkout");
		expect(text).toContain("A card is saved only when you choose to save one");
		expect(text).toContain("checkout offers a save box");
		expect(text).toContain("Your Stripe customer record is deleted");
		expect(text).not.toContain("changes nothing on its own");
		expect(text).not.toContain("nothing at checkout ever offers to save");
		expect(text).not.toContain("no lasting profile of you exists at Stripe");
	});

	it("keeps the served legal texts free of a status claim", () => {
		// The texts still say "nonprofit", which remains true, and make no claim of
		// their own about the 501(c)(3) recognition: that belongs to the pages whose
		// subject it is. Asserted here because a legal page is the most plausible
		// surface for a status claim to creep in unreviewed.
		for (const doc of Object.values(LEGAL_DOCUMENTS)) {
			const text = doc.blocks.join("\n").toLowerCase();
			expect(text).not.toContain("501(c)");
			expect(text).not.toContain("tax-deductible");
			expect(text).not.toContain("tax deductible");
		}
	});
});
