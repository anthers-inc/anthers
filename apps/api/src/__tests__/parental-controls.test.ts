// SPDX-License-Identifier: Apache-2.0
/**
 * Parental controls, end to end — and the pin, which is the whole security model.
 *
 * 🚨 **The threat here is the account holder, not a stranger.** A child holds the session by
 * definition, so every control is one HTTP request away from being lifted by the person it
 * restricts unless the server checks the pin itself. That makes "the panel is hidden in the
 * browser" worth nothing, and it is the shape of test this file is mostly made of: take the
 * session, skip the UI, and try to turn the lock off.
 *
 * ⚠️ **Three enforcement points, none of them redundant.** The resolver refuses a blocked
 * creator or medium; a SQL condition keeps them out of listings, because a grid of cards a
 * child cannot click is an advertisement rather than a protection; and a delivery gate refuses
 * once a household's time is spent. Sabotage any one and a different promise breaks.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { db } from "@anthers/db/client";
import {
	attentionEvents,
	stripeConnectAccounts,
	userPreferences,
	users,
	works,
} from "@anthers/db/schema";
import { reverseParentalListDirection } from "@anthers/shared/parental-controls";
import { eq, sql } from "drizzle-orm";
import app from "../index";
import { createAccount } from "./account-fixture";
import { insertAttentionRange } from "./attention-fixture.js";
import { purgeAccountIds, purgeAccountsCreatedHere } from "./cleanup";
import { handleOf, userIdByName } from "./handles";
import { DB_SETUP_TIMEOUT } from "./setup-timeouts.js";
import { insertWork } from "./work-fixtures.js";

// Every account this suite creates is taken back afterward, on success or failure.
purgeAccountsCreatedHere();

const testFetch = app.fetch;
const ORIGIN = "http://localhost:3000";

function req(path: string, options?: RequestInit) {
	return testFetch(new Request(`http://localhost${path}`, options));
}

function send(path: string, method: string, cookie: string, body: unknown) {
	return req(path, {
		method,
		headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: cookie },
		body: JSON.stringify(body),
	});
}

async function signUp(username: string) {
	return (await createAccount(username)).cookie;
}

const OPEN = { access: [{ threshold: 0, allow: true, price: "0" }] };
const PIN = "4821";

/**
 * A daily cap and the attention range that spends it, sized to fit inside the current day.
 *
 * The test runner pins `TZ=UTC`, and the service's day window starts at local midnight, so
 * a fixture range longer than the time elapsed today straddles that boundary and credits
 * only its post-midnight seconds. That made the time-limit tests fail for the first half
 * hour of every UTC day — CI caught it at `00:00:04` on 2026-10-20. Returning the cap as
 * well as the seconds keeps the fixture and the limit the same number, so the tests say
 * "spend exactly the cap" whatever time it is.
 */
function insideToday(wanted: number): number {
	const now = new Date();
	const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
	const elapsed = Math.floor((now.getTime() - start.getTime()) / 1000);
	return Math.max(1, Math.min(wanted, elapsed - 1));
}

const id = crypto.randomUUID().slice(0, 8);
const childName = `pc_child_${id}`;
const creatorName = `pc_creator_${id}`;
const otherCreatorName = `pc_other_${id}`;

describe("Parental controls", () => {
	let child: string;
	let creatorCookie: string;
	let childId: number;
	let creatorId: number;
	let otherCreatorId: number;
	let videoId: number;
	let textId: number;
	let otherTextId: number;
	let gameId: number;
	let otherGameId: number;
	let orphanGameId: number;

	beforeAll(async () => {
		await db.execute(
			sql`DELETE FROM users WHERE email IN (${sql.join([sql`${`${childName}@example.com`}`, sql`${`${creatorName}@example.com`}`, sql`${`${otherCreatorName}@example.com`}`], sql`, `)})`,
		);
		child = await signUp(childName);
		creatorCookie = await signUp(creatorName);
		await signUp(otherCreatorName);
		childId = await userIdByName(childName);
		creatorId = await userIdByName(creatorName);
		otherCreatorId = await userIdByName(otherCreatorName);

		videoId = (
			await insertWork({
				creatorId,
				type: "video",
				title: "A video",
				streamEnabled: true,
				...OPEN,
			})
		).id;
		textId = (
			await insertWork({
				creatorId,
				type: "text",
				title: "An essay",
				bodyHtml: "<p>the-prose</p>",
				streamEnabled: true,
				...OPEN,
			})
		).id;
		otherTextId = (
			await insertWork({
				creatorId: otherCreatorId,
				type: "text",
				title: "Another essay",
				bodyHtml: "<p>other-prose</p>",
				streamEnabled: true,
				...OPEN,
			})
		).id;
		gameId = (
			await insertWork({
				creatorId,
				type: "game",
				title: "A game",
				bodyHtml: "<p>game-prose</p>",
				streamEnabled: true,
				...OPEN,
			})
		).id;
		otherGameId = (
			await insertWork({
				creatorId: otherCreatorId,
				type: "game",
				title: "Another game",
				bodyHtml: "<p>other-game-prose</p>",
				streamEnabled: true,
				...OPEN,
			})
		).id;
		orphanGameId = (
			await insertWork({
				creatorId,
				type: "game",
				title: "A game whose creator is gone",
				bodyHtml: "<p>orphan-game-prose</p>",
				streamEnabled: true,
				...OPEN,
			})
		).id;
		await db.update(works).set({ creatorId: null }).where(eq(works.id, orphanGameId));

		const set = await send("/api/accounts/me/parental-controls/pin", "PUT", child, { pin: PIN });
		expect(set.status).toBe(200);
	}, DB_SETUP_TIMEOUT);

	afterAll(async () => {
		// The shared purge takes the hosted identities and Works a raw user delete would strand.
		const accounts = await db
			.select({ id: users.id })
			.from(users)
			.where(
				sql`email IN (${sql.join([sql`${`${childName}@example.com`}`, sql`${`${creatorName}@example.com`}`, sql`${`${otherCreatorName}@example.com`}`], sql`, `)})`,
			);
		await purgeAccountIds(accounts.map((a) => a.id));
		// Every pin write this suite made sat in one rate-limit window (they arrive from
		// no address at all, so the shared "unknown" key is the suite's own row); taken
		// back like every other fixture row, on success or failure.
		await db.execute(sql`DELETE FROM rate_limits`);
	});

	/** Put the account back to "a pin and nothing else" between tests. */
	async function reset() {
		// This suite's own rate-limit window is spent between tests (27 pin writes share
		// the "unknown" IP key); cleared the way the suite clears its other fixtures, so
		// the limiter's 10/hour never starves a later case. Suites are isolated, not
		// flooders — this is the test-fixture half of the limiter's contract.
		await db.execute(sql`DELETE FROM rate_limits`);
		await send("/api/accounts/me/parental-controls", "PATCH", child, {
			pin: PIN,
			lockMaturity: false,
			creators: { defaultAllow: true, rules: [] },
			types: { defaultAllow: true, rules: [] },
			limits: { daily: null, weekly: null, monthly: null },
			languageFilter: false,
		});
		await db.delete(attentionEvents).where(eq(attentionEvents.userId, childId));
		// The preferences row too, because the Adult tests below seed one and every column
		// that decides whether the rung is reachable lives on it.
		await db.delete(userPreferences).where(eq(userPreferences.userId, childId));
	}

	/**
	 * Put the account in the state the borrowed card leaves behind: adulthood already
	 * verified, and opted out.
	 *
	 * 🚨 **This is the exploit path, and it needs no Stripe.** `enableAdultAccess` skips the
	 * card check entirely when `adultVerifiedAt` is already set — verification is once, at
	 * enablement — so an account that cleared the funding check before a pin was set can
	 * re-open the rung with a bare POST. That is also the likeliest account to have been
	 * holding somebody else's card, which is why the lock sits above the shortcut.
	 *
	 * ⚠️ **`display: null` is the case that matters and it is the ordinary one.** The Adult
	 * column is empty until somebody sets it and reads back as `hide` from the default, so
	 * opting in writes a real `blur` over it — the escalation. A user who typed `hide`
	 * themselves keeps it, which is why the two are seeded separately.
	 */
	async function alreadyVerified(display: string | null) {
		const seeded = {
			adultOptIn: false,
			adultVerifiedAt: new Date(),
			adultVerifiedMethod: "card_funding",
			adultDisplay: display,
		};
		await db
			.insert(userPreferences)
			.values({ userId: childId, ...seeded })
			.onConflictDoUpdate({ target: userPreferences.userId, set: seeded });
	}

	/** Turn the maturity lock on, with the pin, leaving everything else alone. */
	function lock(on: boolean) {
		return send("/api/accounts/me/parental-controls", "PATCH", child, {
			pin: PIN,
			lockMaturity: on,
		});
	}

	// ── The pin ───────────────────────────────────────────────────────────────

	it("🚨 refuses every write without the pin, from the account's own session", async () => {
		// The threat model in one test. The child holds the session; that must not be enough.
		for (const [path, method, body] of [
			["/api/accounts/me/parental-controls", "PATCH", { pin: "0000", lockMaturity: false }],
			["/api/accounts/me/parental-controls", "DELETE", { pin: "0000" }],
			["/api/accounts/me/parental-controls/pin", "PUT", { pin: "9999", currentPin: "0000" }],
		] as const) {
			const res = await send(path, method, child, body);
			expect(res.status, `${method} ${path}`).toBe(403);
			expect((await res.json()).code).toBe("wrong_pin");
		}
	});

	it("refuses a pin that isn't 4–8 digits", async () => {
		const fresh = await signUp(`pc_pin_${id}`);
		for (const pin of ["123", "123456789", "abcd", "12 34", ""]) {
			const res = await send("/api/accounts/me/parental-controls/pin", "PUT", fresh, { pin });
			expect(res.status, pin).toBe(400);
		}
	});

	it("lets the account holder READ what is set, without saying what the pin is", async () => {
		// A child seeing their own restrictions is not a leak — being told what the rules are
		// is the difference between a boundary and a bug. The pin itself never leaves.
		const res = await req("/api/accounts/me/parental-controls", { headers: { Cookie: child } });
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.enabled).toBe(true);
		expect(JSON.stringify(body)).not.toContain(PIN);
		expect(body).not.toHaveProperty("pinHash");
	});

	// ── The maturity lock ─────────────────────────────────────────────────────

	it("🚨 locks the content-rating settings against the account's own session", async () => {
		await reset();
		await send("/api/accounts/me/parental-controls", "PATCH", child, {
			pin: PIN,
			lockMaturity: true,
		});

		const res = await send("/api/accounts/me/content-preferences", "PATCH", child, {
			mature: "show",
		});
		// Refused, not silently ignored: a setting that appears to save and does not is worse
		// than one that says no.
		expect(res.status).toBe(403);
		expect((await res.json()).code).toBe("parental_locked");

		const prefs = await (
			await req("/api/accounts/me/content-preferences", { headers: { Cookie: child } })
		).json();
		expect(prefs.mature).not.toBe("show");
		await reset();
	});

	it("🚨 locks the kinds of content with the rungs", async () => {
		// Allowing intense horror while blurring substance use is a position a guardian may want to
		// hold, so the lock covers every kind of content as well as the two rungs.
		await reset();
		await send("/api/accounts/me/parental-controls", "PATCH", child, {
			pin: PIN,
			lockMaturity: true,
		});

		const res = await send("/api/accounts/me/content-preferences", "PATCH", child, {
			notes: { violence: "hide" },
		});
		expect(res.status).toBe(403);
		expect((await res.json()).code).toBe("parental_locked");

		const prefs = await (
			await req("/api/accounts/me/content-preferences", { headers: { Cookie: child } })
		).json();
		expect(prefs.notes.violence).toBe("show");
		await reset();
	});

	it("leaves the settings alone when the lock is off", async () => {
		await reset();
		const res = await send("/api/accounts/me/content-preferences", "PATCH", child, {
			mature: "show",
		});
		expect(res.status).toBe(200);
		await reset();
	});

	it("🚨 refuses to OPEN the Adult rung from inside the lock, verified card and all", async () => {
		// The defect this file was missing until 2026-08-29. `lockMaturity` was enforced at
		// `PATCH /me/content-preferences` alone, but reaching Adult work is governed by
		// `adultOptIn` and `adultVerifiedAt`, which a different route writes — so the pin a
		// parent was told closes the borrowed-card gap closed nothing at all.
		await reset();
		await alreadyVerified(null);
		await lock(true);

		const res = await send("/api/accounts/me/adult-access", "POST", child, {});
		expect(res.status).toBe(403);
		expect((await res.json()).code).toBe("parental_locked");

		const access = await (
			await req("/api/accounts/me/adult-access", { headers: { Cookie: child } })
		).json();
		expect(access.optIn).toBe(false);
		expect(access.canReach).toBe(false);

		// ...and the display preference the write would have trampled is still `hide`.
		// `enableAdultAccess` writes a real `blur` over the empty column that reads back as
		// the default, so the same request that opened the rung also made the work *listed*
		// — the one preference the lock is named for.
		const prefs = await (
			await req("/api/accounts/me/content-preferences", { headers: { Cookie: child } })
		).json();
		expect(prefs.adult).toBe("hide");

		// The card check is the same door one step earlier, and it is shut too — nobody is
		// walked through attaching a card to an account that may not use it.
		const setup = await send("/api/accounts/me/adult-access/setup", "POST", child, {});
		expect(setup.status).toBe(403);
		expect((await setup.json()).code).toBe("parental_locked");

		await reset();
	});

	it("⭐ opens it with the lock off, which is what proves the lock is doing the work", async () => {
		// Without this the test above passes for any reason a request might fail — a missing
		// Stripe key on the runner would do it. The same request, same fixture, one switch.
		await reset();
		await alreadyVerified(null);

		const res = await send("/api/accounts/me/adult-access", "POST", child, {});
		expect(res.status).toBe(200);
		expect((await res.json()).canReach).toBe(true);

		const prefs = await (
			await req("/api/accounts/me/content-preferences", { headers: { Cookie: child } })
		).json();
		expect(prefs.adult).toBe("blur");
		await reset();
	});

	it("⭐ counts a completed creator payout onboarding as the age check", async () => {
		// Stripe's Connect onboarding has already checked identity and age, so a creator
		// cleared to be paid should not be asked to add a card to reach the same rung.
		await reset();
		await db.delete(userPreferences).where(eq(userPreferences.userId, creatorId));
		await db
			.insert(stripeConnectAccounts)
			.values({
				userId: creatorId,
				stripeAccountId: `acct_payout_${id}`,
				chargesEnabled: true,
				payoutsEnabled: true,
				onboardingComplete: true,
			})
			.onConflictDoUpdate({
				target: stripeConnectAccounts.userId,
				set: { chargesEnabled: true, payoutsEnabled: true, onboardingComplete: true },
			});

		const res = await send("/api/accounts/me/adult-access", "POST", creatorCookie, {});
		expect(res.status).toBe(200);
		const body = (await res.json()) as { canReach: boolean; method: string | null };
		expect(body.canReach).toBe(true);
		expect(body.method).toBe("payout_standing");

		const [row] = await db
			.select({ method: userPreferences.adultVerifiedMethod })
			.from(userPreferences)
			.where(eq(userPreferences.userId, creatorId));
		expect(row?.method).toBe("payout_standing");
	});

	it("⭐ still lets the account opt back OUT under the lock, because that only tightens", async () => {
		// The asymmetry is deliberate. A lock that stopped somebody making their own account
		// stricter would be protecting nobody, so only the two routes that open the rung
		// answer to it.
		await reset();
		await alreadyVerified("blur");
		await db
			.update(userPreferences)
			.set({ adultOptIn: true })
			.where(eq(userPreferences.userId, childId));
		await lock(true);

		const res = await send("/api/accounts/me/adult-access", "DELETE", child, {});
		expect(res.status).toBe(200);
		expect((await res.json()).canReach).toBe(false);

		// And it cannot be undone from inside the lock, which is the half that matters.
		const back = await send("/api/accounts/me/adult-access", "POST", child, {});
		expect(back.status).toBe(403);
		await reset();
	});

	// ── Creators and media types ──────────────────────────────────────────────

	it("🚨 refuses a blocked creator's Work, and hides it from listings", async () => {
		await reset();
		await send("/api/accounts/me/parental-controls", "PATCH", child, {
			pin: PIN,
			creators: {
				defaultAllow: true,
				rules: [{ key: String(creatorId), allow: false, dailySeconds: null }],
			},
		});

		const { work } = await (
			await req(`/api/content/works/${textId}`, { headers: { Cookie: child } })
		).json();
		expect(work.access.canAccess).toBe(false);
		expect(work.access.reason).toBe("blocked_creator");
		expect(work.bodyHtml).toBe("");

		// ...and it is not in the Library either. Both are needed: the resolver stops it being
		// opened, this stops it being advertised.
		const catalog = await (
			await req(`/api/content/catalog/${await handleOf(creatorName)}`, {
				headers: { Cookie: child },
			})
		).json();
		expect(catalog.works.map((w: { id: number }) => w.id)).not.toContain(textId);

		// An unblocked creator is untouched.
		const other = await (
			await req(`/api/content/works/${otherTextId}`, { headers: { Cookie: child } })
		).json();
		expect(other.work.access.canAccess).toBe(true);
		await reset();
	});

	it("🚨 an allowlist admits only what is on it", async () => {
		await reset();
		await send("/api/accounts/me/parental-controls", "PATCH", child, {
			pin: PIN,
			creators: {
				defaultAllow: false,
				rules: [{ key: String(otherCreatorId), allow: true, dailySeconds: null }],
			},
		});

		const blocked = await (
			await req(`/api/content/works/${textId}`, { headers: { Cookie: child } })
		).json();
		expect(blocked.work.access.reason).toBe("blocked_creator");
		const allowed = await (
			await req(`/api/content/works/${otherTextId}`, { headers: { Cookie: child } })
		).json();
		expect(allowed.work.access.canAccess).toBe(true);
		await reset();
	});

	it("returns current handles for named creator rules so the panel can label them", async () => {
		await reset();
		await send("/api/accounts/me/parental-controls", "PATCH", child, {
			pin: PIN,
			creators: {
				defaultAllow: true,
				rules: [
					{ key: String(creatorId), allow: false, dailySeconds: null },
					{ key: String(otherCreatorId), allow: false, dailySeconds: null },
				],
			},
		});

		const body = await (
			await req("/api/accounts/me/parental-controls", { headers: { Cookie: child } })
		).json();
		expect(body.creatorNames).toEqual({
			[String(creatorId)]: await handleOf(creatorName),
			[String(otherCreatorId)]: await handleOf(otherCreatorName),
		});
		await reset();
	});

	it("carries named rules through a direction change, and enforcement follows the new list", async () => {
		await reset();
		const blocklist = {
			defaultAllow: true,
			rules: [{ key: String(creatorId), allow: false, dailySeconds: null }],
		};
		const allowlist = reverseParentalListDirection(blocklist);

		const saved = await send("/api/accounts/me/parental-controls", "PATCH", child, {
			pin: PIN,
			creators: allowlist,
		});
		expect(saved.status).toBe(200);

		// Reload what the panel would show, and make the resolver answer from the same list.
		const reread = await (
			await req("/api/accounts/me/parental-controls", { headers: { Cookie: child } })
		).json();
		expect(reread.creators).toEqual(allowlist);

		const listed = await (
			await req(`/api/content/works/${textId}`, { headers: { Cookie: child } })
		).json();
		expect(listed.work.access.canAccess).toBe(true);
		const unlisted = await (
			await req(`/api/content/works/${otherTextId}`, { headers: { Cookie: child } })
		).json();
		expect(unlisted.work.access.reason).toBe("blocked_creator");

		// The other direction carries the same key back into a blocklist, where it refuses
		// that creator and releases the unlisted one.
		const reversed = await send("/api/accounts/me/parental-controls", "PATCH", child, {
			pin: PIN,
			creators: reverseParentalListDirection(allowlist),
		});
		expect(reversed.status).toBe(200);
		const blocked = await (
			await req(`/api/content/works/${textId}`, { headers: { Cookie: child } })
		).json();
		expect(blocked.work.access.reason).toBe("blocked_creator");
		const released = await (
			await req(`/api/content/works/${otherTextId}`, { headers: { Cookie: child } })
		).json();
		expect(released.work.access.canAccess).toBe(true);
		await reset();
	});

	it("blocks a medium without touching the rest", async () => {
		await reset();
		await send("/api/accounts/me/parental-controls", "PATCH", child, {
			pin: PIN,
			types: { defaultAllow: true, rules: [{ key: "video", allow: false, dailySeconds: null }] },
		});

		const video = await (
			await req(`/api/content/works/${videoId}`, { headers: { Cookie: child } })
		).json();
		expect(video.work.access.reason).toBe("blocked_type");
		const text = await (
			await req(`/api/content/works/${textId}`, { headers: { Cookie: child } })
		).json();
		expect(text.work.access.canAccess).toBe(true);
		await reset();
	});

	it("⭐ never blocks a creator from their own work", async () => {
		// A young creator locked out of the thing they made would be a strange way to protect
		// them, and it would make their own Work un-editable.
		await send("/api/accounts/me/parental-controls/pin", "PUT", creatorCookie, { pin: PIN });
		await send("/api/accounts/me/parental-controls", "PATCH", creatorCookie, {
			pin: PIN,
			creators: {
				defaultAllow: false,
				rules: [{ key: String(otherCreatorId), allow: true, dailySeconds: null }],
			},
		});
		const res = await req(`/api/content/works/${textId}`, { headers: { Cookie: creatorCookie } });
		const { work } = await res.json();
		// The owner shape, which carries no verdict at all — they reached it.
		expect(work.bodyHtml).toBe("<p>the-prose</p>");
		await send("/api/accounts/me/parental-controls", "DELETE", creatorCookie, { pin: PIN });
	});

	// ── Time limits ───────────────────────────────────────────────────────────

	it("🚨 withholds the deliverable once the day's time is spent", async () => {
		await reset();
		const cap = insideToday(1800);
		await send("/api/accounts/me/parental-controls", "PATCH", child, {
			pin: PIN,
			limits: { daily: cap, weekly: null, monthly: null },
		});

		const before = await (
			await req(`/api/content/works/${textId}`, { headers: { Cookie: child } })
		).json();
		expect(before.work.bodyHtml).toBe("<p>the-prose</p>");

		await insertAttentionRange({
			userId: childId,
			creatorId,
			workId: textId,
			eventType: "read",
			seconds: cap,
			publicAccess: true,
		});

		const after = await (
			await req(`/api/content/works/${textId}`, { headers: { Cookie: child } })
		).json();
		expect(after.work.bodyHtml).toBe("");
		// ⚠️ The Work still reports itself reachable and free. What ran out belongs to the
		// account, exactly as with the Public Access allowance — a Work that described itself
		// as gated by somebody's household would be describing the wrong thing.
		expect(after.work.access.canAccess).toBe(true);
		expect(after.work.access.isFree).toBe(true);
		await reset();
	});

	it("🚨 counts time against work the account PAID for, not only the commons", async () => {
		// The Public Access meter asks what the commons owes a user; this asks how long
		// somebody has been consuming. Filtering on `public_access` here would let a whole
		// household limit be bypassed by anything that was bought.
		await reset();
		const cap = insideToday(600);
		await send("/api/accounts/me/parental-controls", "PATCH", child, {
			pin: PIN,
			limits: { daily: cap, weekly: null, monthly: null },
		});
		await insertAttentionRange({
			userId: childId,
			creatorId,
			workId: textId,
			eventType: "read",
			seconds: cap,
			// Not the commons — gated work they cleared, or bought.
			publicAccess: false,
		});

		const { work } = await (
			await req(`/api/content/works/${textId}`, { headers: { Cookie: child } })
		).json();
		expect(work.bodyHtml).toBe("");
		await reset();
	});

	it("refuses the delivery routes with a reason, not a price", async () => {
		await reset();
		const cap = insideToday(60);
		await send("/api/accounts/me/parental-controls", "PATCH", child, {
			pin: PIN,
			limits: { daily: cap, weekly: null, monthly: null },
		});
		await insertAttentionRange({
			userId: childId,
			creatorId,
			workId: videoId,
			eventType: "watch",
			seconds: cap,
			publicAccess: true,
		});

		const res = await req(`/api/content/works/${videoId}/hls/master.m3u8`, {
			headers: { Cookie: child },
			redirect: "manual",
		});
		// 403, never 402. A spent allowance is "you may, and here is how"; a time limit has no
		// price, and offering one would be the platform selling a way around somebody's parent.
		expect(res.status).toBe(403);
		expect((await res.json()).code).toBe("parental_time_limit");
		await reset();
	});

	it("a type-scoped cap ignores other media from the same creator", async () => {
		await reset();
		const cap = insideToday(600);
		await send("/api/accounts/me/parental-controls", "PATCH", child, {
			pin: PIN,
			types: {
				defaultAllow: true,
				rules: [{ key: "game", allow: true, dailySeconds: cap }],
			},
		});
		// Spend the cap watching the creator's writing, not their games.
		await insertAttentionRange({
			userId: childId,
			creatorId,
			workId: textId,
			eventType: "read",
			seconds: cap,
			publicAccess: true,
		});

		const { work } = await (
			await req(`/api/content/works/${gameId}`, { headers: { Cookie: child } })
		).json();
		expect(work.bodyHtml).toBe("<p>game-prose</p>");
		await reset();
	});

	it("a type-scoped cap accumulates games across creators and reaches a null-creator Work", async () => {
		await reset();
		const cap = insideToday(600);
		await send("/api/accounts/me/parental-controls", "PATCH", child, {
			pin: PIN,
			types: {
				defaultAllow: true,
				rules: [{ key: "game", allow: true, dailySeconds: cap }],
			},
		});
		await insertAttentionRange({
			userId: childId,
			creatorId,
			workId: gameId,
			eventType: "play",
			seconds: cap,
			publicAccess: true,
		});

		const other = await (
			await req(`/api/content/works/${otherGameId}`, { headers: { Cookie: child } })
		).json();
		expect(other.work.bodyHtml).toBe("");
		const orphan = await (
			await req(`/api/content/works/${orphanGameId}`, { headers: { Cookie: child } })
		).json();
		expect(orphan.work.bodyHtml).toBe("");
		// The same creator's writing is not game time and stays readable.
		const writing = await (
			await req(`/api/content/works/${textId}`, { headers: { Cookie: child } })
		).json();
		expect(writing.work.bodyHtml).toBe("<p>the-prose</p>");
		await reset();
	});

	it("a per-creator cap bites before the whole-app one", async () => {
		await reset();
		const cap = insideToday(600);
		await send("/api/accounts/me/parental-controls", "PATCH", child, {
			pin: PIN,
			limits: { daily: 7200, weekly: null, monthly: null },
			creators: {
				defaultAllow: true,
				rules: [{ key: String(creatorId), allow: true, dailySeconds: cap }],
			},
		});
		await insertAttentionRange({
			userId: childId,
			creatorId,
			workId: textId,
			eventType: "read",
			seconds: cap,
			publicAccess: true,
		});

		const capped = await (
			await req(`/api/content/works/${textId}`, { headers: { Cookie: child } })
		).json();
		expect(capped.work.bodyHtml).toBe("");
		// The whole-app budget is nowhere near spent, so another creator is still reachable.
		const other = await (
			await req(`/api/content/works/${otherTextId}`, { headers: { Cookie: child } })
		).json();
		expect(other.work.bodyHtml).toBe("<p>other-prose</p>");
		await reset();
	});

	// ── Turning it off ────────────────────────────────────────────────────────

	it("clears everything with the pin, and the account is unrestricted again", async () => {
		await reset();
		await send("/api/accounts/me/parental-controls", "PATCH", child, {
			pin: PIN,
			types: { defaultAllow: false, rules: [] },
		});
		expect(
			(await (await req(`/api/content/works/${textId}`, { headers: { Cookie: child } })).json())
				.work.access.reason,
		).toBe("blocked_type");

		const gone = await send("/api/accounts/me/parental-controls", "DELETE", child, { pin: PIN });
		expect(gone.status).toBe(200);
		expect((await gone.json()).enabled).toBe(false);

		const { work } = await (
			await req(`/api/content/works/${textId}`, { headers: { Cookie: child } })
		).json();
		expect(work.access.canAccess).toBe(true);

		// And the pin is genuinely gone rather than remembered — a row of falses would leave
		// the account holding a pin nobody set.
		expect(
			(await send("/api/accounts/me/parental-controls", "PATCH", child, { pin: PIN })).status,
		).toBe(403);
		await send("/api/accounts/me/parental-controls/pin", "PUT", child, { pin: PIN });
	});
});

describe("the pin's pacing", () => {
	const pacedName = `pc_paced_${id}`;
	let paced: string;

	beforeAll(async () => {
		paced = await signUp(pacedName);
		const set = await send("/api/accounts/me/parental-controls/pin", "PUT", paced, { pin: PIN });
		expect(set.status).toBe(200);
	}, DB_SETUP_TIMEOUT);

	afterAll(async () => {
		const accounts = await db
			.select({ id: users.id })
			.from(users)
			.where(eq(users.email, `${pacedName}@example.com`));
		await purgeAccountIds(accounts.map((a) => a.id));
		await db.execute(sql`DELETE FROM rate_limits WHERE door LIKE 'parental-pin%'`);
	});

	/**
	 * Walk one route until it refuses the pace rather than the pin.
	 *
	 * 🚨 **All three routes are the same oracle when they are not all limited.** The pin is
	 * four to eight digits and the attacker holds the session, so the only thing between them
	 * and the whole space is how often the comparison runs. `PATCH` had a limiter; `PUT .../pin`
	 * and `DELETE` compared the pin as fast as anybody could send it.
	 */
	async function walk(label: string, path: string, method: string, body: unknown, ip: string) {
		await db.execute(sql`DELETE FROM rate_limits WHERE door LIKE 'parental-pin%'`);
		let limitedAt = 0;
		for (let i = 1; i <= 16; i++) {
			const res = await req(path, {
				method,
				headers: {
					"Content-Type": "application/json",
					Origin: ORIGIN,
					Cookie: paced,
					"X-Forwarded-For": ip,
				},
				body: JSON.stringify(body),
			});
			if (res.status === 429) {
				limitedAt = i;
				break;
			}
			expect(res.status, `${label} attempt ${i}`).toBe(403);
		}
		expect(limitedAt, `${label} was never refused for pace`).toBeGreaterThan(0);
		expect(limitedAt, `${label} allowed too many guesses`).toBeLessThanOrEqual(11);
	}

	it("refuses a burst on every route that compares it", async () => {
		const knob = process.env.RATE_LIMITS_DISABLED;
		delete process.env.RATE_LIMITS_DISABLED;
		try {
			await walk(
				"PATCH /me/parental-controls",
				"/api/accounts/me/parental-controls",
				"PATCH",
				{ pin: "0000", lockMaturity: true },
				"198.51.100.51",
			);
			await walk(
				"PUT /me/parental-controls/pin",
				"/api/accounts/me/parental-controls/pin",
				"PUT",
				{ pin: "9999", currentPin: "0000" },
				"198.51.100.52",
			);
			await walk(
				"DELETE /me/parental-controls",
				"/api/accounts/me/parental-controls",
				"DELETE",
				{ pin: "0000" },
				"198.51.100.53",
			);
		} finally {
			if (knob !== undefined) process.env.RATE_LIMITS_DISABLED = knob;
			await db.execute(sql`DELETE FROM rate_limits WHERE door LIKE 'parental-pin%'`);
		}
	});
});
