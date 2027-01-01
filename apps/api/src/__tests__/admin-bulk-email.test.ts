// SPDX-License-Identifier: Apache-2.0
/**
 * One-off email: the groups, the review, the confirmed send, and the job that drains the snapshot.
 *
 * 🚨 **The audience cases are rules about absences, so only this file can catch a regression.**
 * An unverified address, a suspended account and a deletion-pending account must not be in
 * "Every User"; a brought identity must not be in the hosted group; and creator mode without
 * completed payout setup is not creator standing. Each is a listing that would still answer 200
 * with a plausible count if the predicate were wrong.
 *
 * The route suite stubs `queue.send`, so no worker starts and nothing is mailed. The job suite
 * calls the handler directly with `intervalMs: 0` and spies `sendEmail`, which is the only place
 * a send is exercised at all: `sendEmail` refuses under the test runner, so the proof here is the
 * recipient selection, the ledger latch and the counts, never delivery.
 */
import { afterAll, beforeAll, describe, expect, it, spyOn } from "bun:test";
import { db } from "@anthers/db/client";
import { bulkEmailSends, outboundEmails } from "@anthers/db/schema";
import { eq, like } from "drizzle-orm";
import app from "../index";
import { runBulkEmailSend } from "../jobs/bulk-email";
import { queue } from "../jobs/queue";
import {
	BULK_EMAIL_AUDIENCES,
	bulkEmailLedgerPrefix,
	listBulkEmailAudience,
	renderBulkEmail,
} from "../services/bulk-email";
import * as emailService from "../services/email";
import { createAccount, type FixtureAccount } from "./account-fixture";
import { type AdminFixture, createAdminFixture } from "./admin-fixture";
import { purgeAccountsCreatedHere, purgeAdminAccountsCreatedHere } from "./cleanup";
import { enablePayoutsFor } from "./payouts-fixture";
import { DB_SETUP_TIMEOUT } from "./setup-timeouts.js";

purgeAccountsCreatedHere();
purgeAdminAccountsCreatedHere();

const testFetch = app.fetch;
const ADMIN_HOST = "http://admin.anthers.test";
const SITE_HOST = "http://anthers.test";

function req(path: string, options?: RequestInit) {
	return testFetch(new Request(`${ADMIN_HOST}${path}`, options));
}

function post(path: string, cookie: string, body: unknown, origin = ADMIN_HOST) {
	return req(path, {
		method: "POST",
		headers: { Cookie: cookie, Origin: origin, "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});
}

const RUN = crypto.randomUUID().slice(0, 8);

let savedAdminUrl: string | undefined;
let admin: AdminFixture;
let adminCookie = "";
let siteCookie = "";

let plain: FixtureAccount;
let unverified: FixtureAccount;
let suspended: FixtureAccount;
let deletionPending: FixtureAccount;
let hosted: FixtureAccount;
let brought: FixtureAccount;
let modeOnly: FixtureAccount;
let creator: FixtureAccount;

let sendSpy: ReturnType<typeof spyOn>;

/** Emails in one group, read through the same function the screen and the send use. */
async function audienceEmails(audienceId: string): Promise<string[]> {
	const loaded = await listBulkEmailAudience(audienceId, 10_000);
	if (!loaded) throw new Error(`No audience ${audienceId}`);
	return loaded.recipients.map((recipient) => recipient.email);
}

beforeAll(async () => {
	savedAdminUrl = process.env.ADMIN_URL;
	process.env.ADMIN_URL = ADMIN_HOST;

	sendSpy = spyOn(queue, "send").mockImplementation((async () => "stub-job") as typeof queue.send);

	admin = await createAdminFixture(`bulk-o-${RUN}`);
	adminCookie = admin.cookie;
	siteCookie = (
		await createAccount(`bulk_site_${RUN}`, {
			email: `bulk_site_${RUN}@example.com`,
			emailVerified: true,
		})
	).cookie;

	plain = await createAccount(`bulk_plain_${RUN}`, {
		email: `bulk_plain_${RUN}@example.com`,
		emailVerified: true,
	});
	unverified = await createAccount(`bulk_unverified_${RUN}`, {
		email: `bulk_unverified_${RUN}@example.com`,
	});
	suspended = await createAccount(`bulk_suspended_${RUN}`, {
		email: `bulk_suspended_${RUN}@example.com`,
		emailVerified: true,
		fields: { suspendedAt: new Date() },
	});
	deletionPending = await createAccount(`bulk_deleting_${RUN}`, {
		email: `bulk_deleting_${RUN}@example.com`,
		emailVerified: true,
		fields: { deletionRequestedAt: new Date() },
	});
	hosted = await createAccount(`bulk_hosted_${RUN}`, {
		email: `bulk_hosted_${RUN}@example.com`,
		emailVerified: true,
	});
	brought = await createAccount(`bulk_brought_${RUN}`, {
		email: `bulk_brought_${RUN}@example.com`,
		emailVerified: true,
		identity: "brought",
	});
	modeOnly = await createAccount(`bulk_mode_${RUN}`, {
		email: `bulk_mode_${RUN}@example.com`,
		emailVerified: true,
		fields: { creatorMode: true },
	});
	creator = await createAccount(`bulk_creator_${RUN}`, {
		email: `bulk_creator_${RUN}@example.com`,
		emailVerified: true,
	});
	await enablePayoutsFor(creator.userId);
}, DB_SETUP_TIMEOUT);

afterAll(async () => {
	sendSpy.mockRestore();
	if (savedAdminUrl === undefined) delete process.env.ADMIN_URL;
	else process.env.ADMIN_URL = savedAdminUrl;
});

describe("the one-off email routes' gates", () => {
	it("🚨 401s without a session and with a main-site session", async () => {
		const noSession = await req("/api/admin/bulk-email");
		expect(noSession.status).toBe(401);

		const siteSession = await req("/api/admin/bulk-email", {
			headers: { Cookie: siteCookie },
		});
		expect(siteSession.status).toBe(401);
	});

	it("🚨 404s off the admin host, and refuses a send from a bad origin", async () => {
		const offHost = await testFetch(
			new Request(`${SITE_HOST}/api/admin/bulk-email`, {
				headers: { Cookie: adminCookie },
			}),
		);
		expect(offHost.status).toBe(404);

		const badOrigin = await post(
			"/api/admin/bulk-email/send",
			adminCookie,
			{},
			"http://evil.example",
		);
		expect(badOrigin.status).toBe(403);
	});
});

describe("the audience definitions", () => {
	it("Every User is a verified account in good standing and not on its way out", async () => {
		const emails = await audienceEmails("every-user");
		expect(emails).toContain(plain.email);
		expect(emails).toContain(hosted.email);
		expect(emails).toContain(creator.email);
		expect(emails).toContain(brought.email);
		expect(emails).not.toContain(unverified.email);
		expect(emails).not.toContain(suspended.email);
		expect(emails).not.toContain(deletionPending.email);
	});

	it("Every User with a Hosted Identity is the hosted subset, not every account", async () => {
		const emails = await audienceEmails("hosted-identity");
		expect(emails).toContain(hosted.email);
		expect(emails).toContain(plain.email);
		expect(emails).not.toContain(brought.email);
	});

	it("Every Creator is creator standing, not the creator-mode switch", async () => {
		const emails = await audienceEmails("creator");
		expect(emails).toContain(creator.email);
		expect(emails).not.toContain(modeOnly.email);
		expect(emails).not.toContain(plain.email);
	});
});

describe("GET /bulk-email — the groups", () => {
	it("answers every group with its current count and the transport a send will use", async () => {
		const res = await req("/api/admin/bulk-email", { headers: { Cookie: adminCookie } });
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			transport: { kind: string; url?: string };
			maxRecipients: number;
			sampleLimit: number;
			audiences: { id: string; count: number; label: string; description: string }[];
			recent: unknown[];
		};
		expect(body.audiences.map((audience) => audience.id)).toEqual(
			BULK_EMAIL_AUDIENCES.map((audience) => audience.id),
		);
		for (const audience of body.audiences) {
			expect(audience.count).toBeGreaterThanOrEqual(0);
			expect(audience.label.length).toBeGreaterThan(0);
			expect(audience.description.length).toBeGreaterThan(0);
		}
		// The fixture's creator is in the group; the count is a real count, not a placeholder.
		const creators = body.audiences.find((audience) => audience.id === "creator");
		expect(creators?.count ?? 0).toBeGreaterThanOrEqual(1);
		expect(["mail-catcher", "provider", "none"]).toContain(body.transport.kind);
		expect(body.maxRecipients).toBe(5_000);
		expect(body.sampleLimit).toBe(12);
		expect(Array.isArray(body.recent)).toBe(true);
	});
});

describe("POST /bulk-email/preview — the review", () => {
	it("renders the same message the send will carry, escapes it, and samples the group", async () => {
		const res = await post("/api/admin/bulk-email/preview", adminCookie, {
			audience: "creator",
			subject: `  A note for ${RUN}  `,
			body: "First paragraph.\n\nSecond <paragraph> & more.",
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			reviewKey: string;
			audience: {
				id: string;
				count: number;
				sample: { userId: number; email: string; handle: string }[];
			};
			subject: string;
			html: string;
		};
		expect(body.reviewKey).toMatch(
			/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
		);
		expect(body.audience.id).toBe("creator");
		expect(body.audience.count).toBeGreaterThanOrEqual(1);
		expect(body.audience.sample.length).toBe(Math.min(12, body.audience.count));
		for (const recipient of body.audience.sample) {
			expect(recipient.email).toContain("@");
			expect(recipient.handle.length).toBeGreaterThan(0);
		}
		expect(body.subject).toBe(`A note for ${RUN}`);
		// The product's own shell and the operator's words, with HTML escaped rather than trusted.
		expect(body.html).toContain("Anthers");
		expect(body.html).toContain("First paragraph.");
		expect(body.html).toContain("Second &lt;paragraph&gt; &amp; more.");
		expect(body.html).not.toContain("<paragraph>");
		expect(body.html).toContain("You're receiving this because you have an Anthers account.");
	});

	it("refuses an empty message, a malformed body, and a group that does not exist", async () => {
		const empty = await post("/api/admin/bulk-email/preview", adminCookie, {
			audience: "creator",
			subject: "",
			body: "",
		});
		expect(empty.status).toBe(400);

		const malformed = await post("/api/admin/bulk-email/preview", adminCookie, {
			subject: "A subject",
			body: "A body",
		});
		expect(malformed.status).toBe(400);

		const unknown = await post("/api/admin/bulk-email/preview", adminCookie, {
			audience: "not-a-group",
			subject: "A subject",
			body: "A body",
		});
		expect(unknown.status).toBe(404);
	});
});

describe("GET /bulk-email/recipients — the whole group", () => {
	it("answers every address the send would resolve, not only the review's sample", async () => {
		const res = await req("/api/admin/bulk-email/recipients?audience=creator", {
			headers: { Cookie: adminCookie },
		});
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			audience: { id: string; label: string; count: number };
			recipients: { email: string; handle: string }[];
			truncated: boolean;
		};
		expect(body.audience.id).toBe("creator");
		expect(body.audience.label).toBe("Every Creator");
		expect(body.audience.count).toBeGreaterThanOrEqual(1);
		expect(body.recipients).toHaveLength(Math.min(body.audience.count, 5_000));
		expect(body.recipients.some((recipient) => recipient.email === creator.email)).toBe(true);
		for (const recipient of body.recipients) {
			expect(recipient.email).toContain("@");
			expect(recipient.handle.length).toBeGreaterThan(0);
		}
		expect(body.truncated).toBe(false);
	});

	it("404s for a group that does not exist", async () => {
		const res = await req("/api/admin/bulk-email/recipients?audience=not-a-group", {
			headers: { Cookie: adminCookie },
		});
		expect(res.status).toBe(404);
	});
});

describe("POST /bulk-email/send — the confirmed send", () => {
	const reviewBody = {
		audience: "creator",
		subject: `A confirmed note for ${RUN}`,
		body: "The body of the confirmed note.",
	};

	let reviewKey = "";
	let expectedCount = 0;
	let sendId = 0;

	it("freezes the recipient list and the rendered message, then answers the same review once", async () => {
		const preview = await post("/api/admin/bulk-email/preview", adminCookie, reviewBody);
		expect(preview.status).toBe(200);
		const reviewed = (await preview.json()) as {
			reviewKey: string;
			audience: { count: number };
		};
		reviewKey = reviewed.reviewKey;
		expectedCount = reviewed.audience.count;
		expect(expectedCount).toBeGreaterThanOrEqual(1);

		const res = await post("/api/admin/bulk-email/send", adminCookie, {
			reviewKey,
			...reviewBody,
			expectedRecipientCount: expectedCount,
		});
		expect(res.status).toBe(200);
		const sent = (await res.json()) as {
			sendId: number;
			recipients: number;
			queued: boolean;
			alreadyQueued: boolean;
		};
		expect(sent.recipients).toBe(expectedCount);
		expect(sent.queued).toBe(true);
		expect(sent.alreadyQueued).toBe(false);
		sendId = sent.sendId;

		const [row] = await db.select().from(bulkEmailSends).where(eq(bulkEmailSends.id, sendId));
		expect(row.reviewKey).toBe(reviewKey);
		expect(row.audienceId).toBe("creator");
		expect(row.audienceLabel).toBe("Every Creator");
		expect(row.subject).toBe(reviewBody.subject);
		expect(row.body).toBe(reviewBody.body);
		expect(row.recipientCount).toBe(expectedCount);
		expect(row.recipients).toHaveLength(expectedCount);
		expect(row.recipients).toContainEqual({ userId: creator.userId, email: creator.email });
		expect(row.html).toBe(
			renderBulkEmail({ subject: reviewBody.subject, body: reviewBody.body }).html,
		);
		expect(row.finishedAt).toBeNull();
		// The composer is the signed-in admin, not a fixture stand-in.
		expect(row.composerAdminId).toBe(admin.id);

		// The ledger is the JOB's record, written one recipient at a time immediately before each
		// send. The send route's durable snapshot is the `recipients` array above; asserting a
		// ledger row here would be asserting the worker had already run.

		// The same review arriving twice is the same send, not a second one.
		const again = await post("/api/admin/bulk-email/send", adminCookie, {
			reviewKey,
			...reviewBody,
			expectedRecipientCount: expectedCount,
		});
		expect(again.status).toBe(200);
		const repeated = (await again.json()) as { sendId: number; alreadyQueued: boolean };
		expect(repeated.sendId).toBe(sendId);
		expect(repeated.alreadyQueued).toBe(true);
		const sends = await db
			.select({ id: bulkEmailSends.id })
			.from(bulkEmailSends)
			.where(eq(bulkEmailSends.reviewKey, reviewKey));
		expect(sends).toHaveLength(1);
	});

	it("refuses a count that moved and a review key reused for different content", async () => {
		const changed = await post("/api/admin/bulk-email/send", adminCookie, {
			reviewKey: crypto.randomUUID(),
			...reviewBody,
			expectedRecipientCount: expectedCount + 10,
		});
		expect(changed.status).toBe(409);
		const changedBody = (await changed.json()) as { code: string; count: number };
		expect(changedBody.code).toBe("count_changed");
		expect(changedBody.count).toBe(expectedCount);

		const reused = await post("/api/admin/bulk-email/send", adminCookie, {
			reviewKey,
			audience: "creator",
			subject: "A different subject",
			body: "A different body",
			expectedRecipientCount: expectedCount,
		});
		expect(reused.status).toBe(409);
		const reusedBody = (await reused.json()) as { code: string };
		expect(reusedBody.code).toBe("review_key_reused");
	});

	afterAll(async () => {
		if (sendId === 0) return;
		await db
			.delete(outboundEmails)
			.where(like(outboundEmails.dedupeKey, `${bulkEmailLedgerPrefix(sendId)}%`));
		await db.delete(bulkEmailSends).where(eq(bulkEmailSends.id, sendId));
	});
});

describe("the send job", () => {
	let sendId = 0;
	let sendEmailSpy: ReturnType<typeof spyOn>;
	let calls = 0;

	beforeAll(async () => {
		const recipients = [
			{ userId: plain.userId, email: plain.email },
			{ userId: hosted.userId, email: hosted.email },
		];
		const rendered = renderBulkEmail({
			subject: `A job note for ${RUN}`,
			body: "The job's body.",
		});
		const [row] = await db
			.insert(bulkEmailSends)
			.values({
				reviewKey: crypto.randomUUID(),
				audienceId: "every-user",
				audienceLabel: "Every User",
				subject: rendered.subject,
				body: "The job's body.",
				html: rendered.html,
				recipients,
				recipientCount: recipients.length,
			})
			.returning({ id: bulkEmailSends.id });
		sendId = row.id;
	});

	it("writes each ledger row before its send, continues past a refusal, and records both", async () => {
		sendEmailSpy = spyOn(emailService, "sendEmail").mockImplementation(async () => {
			calls += 1;
			// The first address is accepted; the second is refused. The job must not stop.
			return calls === 1
				? { sent: true, messageId: "example-message-1" }
				: { sent: false, messageId: null };
		});

		const result = await runBulkEmailSend(sendId, { intervalMs: 0 });
		expect(result).toEqual({ sent: 1, failed: 1 });
		expect(calls).toBe(2);

		const [row] = await db.select().from(bulkEmailSends).where(eq(bulkEmailSends.id, sendId));
		expect(row.sentCount).toBe(1);
		expect(row.failedCount).toBe(1);
		expect(row.finishedAt).not.toBeNull();

		const ledger = await db
			.select({
				dedupeKey: outboundEmails.dedupeKey,
				recipient: outboundEmails.recipient,
				sentAt: outboundEmails.sentAt,
				messageId: outboundEmails.messageId,
			})
			.from(outboundEmails)
			.where(like(outboundEmails.dedupeKey, `${bulkEmailLedgerPrefix(sendId)}%`));
		expect(ledger).toHaveLength(2);
		const accepted = ledger.find((mail) => mail.recipient === plain.email);
		expect(accepted?.sentAt).not.toBeNull();
		expect(accepted?.messageId).toBe("example-message-1");
		const refused = ledger.find((mail) => mail.recipient === hosted.email);
		expect(refused?.sentAt).toBeNull();
	});

	it("does not re-send a finished send when the job is delivered again", async () => {
		const before = calls;
		const result = await runBulkEmailSend(sendId, { intervalMs: 0 });
		expect(result).toEqual({ sent: 1, failed: 1 });
		expect(calls).toBe(before);
	});

	afterAll(async () => {
		sendEmailSpy.mockRestore();
		if (sendId === 0) return;
		await db
			.delete(outboundEmails)
			.where(like(outboundEmails.dedupeKey, `${bulkEmailLedgerPrefix(sendId)}%`));
		await db.delete(bulkEmailSends).where(eq(bulkEmailSends.id, sendId));
	});
});
