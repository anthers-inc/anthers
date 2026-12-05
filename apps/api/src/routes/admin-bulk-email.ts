// SPDX-License-Identifier: Apache-2.0
/**
 * The admin console's one-off email tool: the groups, a review of the message and its recipients,
 * the confirmed send, and a send's progress.
 *
 * 🚨 **The review is part of the protocol rather than a screen someone may skip.** The preview
 * answers the exact count and a sample of the group, plus the HTML the message will carry; the
 * send carries that preview's `reviewKey` and the count it showed. The server resolves the group
 * again, refuses a count that moved, and refuses a reused key whose content changed. A client that
 * posts straight to send cannot mail a group it never reviewed, and a group that gained people
 * between review and send is sent back through the review rather than quietly mailed.
 *
 * The sub-router sits behind the admin app's own host and session gates, mounted after
 * `requireAdminSession` in `admin.ts`; every POST is origin-checked there too.
 */

import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import type { AdminEnv } from "../middleware/admin.js";
import { invalidBody } from "../middleware/validate.js";
import {
	BULK_EMAIL_MAX_RECIPIENTS,
	BULK_EMAIL_SAMPLE_LIMIT,
	countBulkEmailAudience,
	listBulkEmailAudience,
	loadBulkEmailAudiences,
	loadBulkEmailSend,
	recentBulkEmailSends,
	renderBulkEmail,
	startBulkEmailSend,
} from "../services/bulk-email.js";
import { mailTransport } from "../services/email.js";

const messageSchema = z.object({
	audience: z.string().trim().min(1).max(60),
	subject: z.string().trim().min(1, "Write a subject.").max(200),
	body: z.string().trim().min(1, "Write the message.").max(20_000),
});

const sendSchema = messageSchema.extend({
	reviewKey: z.string().uuid(),
	expectedRecipientCount: z.number().int().min(0).max(1_000_000),
});

export const bulkEmailRoutes = new Hono<AdminEnv>()
	// The compose screen's first read: every group with its current count, where mail goes, and
	// the last few sends so an operator can see whether the previous one finished.
	.get("/", async (c) => {
		const [audiences, recent] = await Promise.all([
			loadBulkEmailAudiences(),
			recentBulkEmailSends(),
		]);
		return c.json({
			transport: mailTransport(),
			maxRecipients: BULK_EMAIL_MAX_RECIPIENTS,
			sampleLimit: BULK_EMAIL_SAMPLE_LIMIT,
			audiences,
			recent,
		});
	})

	// The review step. No write: it resolves the group now, names a sample, renders the message
	// through the same function the worker's stored HTML came from, and mints the confirmation
	// token the send will carry.
	.post("/preview", zValidator("json", messageSchema, invalidBody), async (c) => {
		const { audience: audienceId, subject, body } = c.req.valid("json");
		const loaded = await listBulkEmailAudience(audienceId, BULK_EMAIL_SAMPLE_LIMIT);
		if (!loaded) return c.json({ error: "No such recipient group." }, 404);
		const count = await countBulkEmailAudience(loaded.audience);
		const rendered = renderBulkEmail({ subject, body });
		return c.json({
			reviewKey: crypto.randomUUID(),
			audience: {
				id: loaded.audience.id,
				label: loaded.audience.label,
				description: loaded.audience.description,
				count,
				sample: loaded.recipients,
			},
			subject: rendered.subject,
			html: rendered.html,
		});
	})

	// The confirmed send. The result's `alreadyQueued` is true when this exact review arrived a
	// second time, which is the safe answer to a retried request: the same send, not a new one.
	.post("/send", zValidator("json", sendSchema, invalidBody), async (c) => {
		const admin = c.get("admin");
		const { reviewKey, audience, subject, body, expectedRecipientCount } = c.req.valid("json");
		const result = await startBulkEmailSend({
			reviewKey,
			audienceId: audience,
			subject,
			body,
			expectedRecipientCount,
			adminId: admin.id,
		});
		if (result.status === "refused") {
			switch (result.reason) {
				case "unknown_audience":
					return c.json({ error: "No such recipient group.", code: "unknown_audience" }, 404);
				case "no_recipients":
					return c.json(
						{
							error: "That group has no one in it, so there is nothing to send.",
							code: "no_recipients",
						},
						400,
					);
				case "too_many":
					return c.json(
						{
							error: `That group has ${(result.count ?? 0).toLocaleString()} people, and one send carries at most ${BULK_EMAIL_MAX_RECIPIENTS.toLocaleString()}.`,
							code: "too_many",
							count: result.count,
						},
						400,
					);
				case "count_changed":
					return c.json(
						{
							error: `The group now has ${result.count} people, not the ${expectedRecipientCount} the review showed. Review it again before sending.`,
							code: "count_changed",
							count: result.count,
						},
						409,
					);
				case "review_key_reused":
					return c.json(
						{
							error: "That review already belongs to a different message. Review this one again.",
							code: "review_key_reused",
						},
						409,
					);
			}
		}
		return c.json({
			sendId: result.sendId,
			recipients: result.recipients,
			queued: true,
			alreadyQueued: result.alreadyQueued,
		});
	})

	// The whole recipient list, for the review's "show all" rather than the first twelve. A read
	// of the same predicate the send resolves; capped at the tool's own maximum, which a group
	// larger than it has already been refused by the send path.
	.get("/recipients", async (c) => {
		const audienceId = c.req.query("audience") ?? "";
		const loaded = await listBulkEmailAudience(audienceId, BULK_EMAIL_MAX_RECIPIENTS + 1);
		if (!loaded) return c.json({ error: "No such recipient group." }, 404);
		const count = await countBulkEmailAudience(loaded.audience);
		return c.json({
			audience: {
				id: loaded.audience.id,
				label: loaded.audience.label,
				count,
			},
			recipients: loaded.recipients
				.slice(0, BULK_EMAIL_MAX_RECIPIENTS)
				.map(({ email, handle }) => ({ email, handle })),
			truncated: count > BULK_EMAIL_MAX_RECIPIENTS,
		});
	})

	// The progress card's poll. A send's counts come from the ledger when the job closes, so an
	// unfinished send reports partial numbers rather than claiming success.
	.get("/sends/:id", async (c) => {
		const id = Number(c.req.param("id"));
		if (!Number.isInteger(id) || id <= 0) return c.json({ error: "No such send." }, 404);
		const send = await loadBulkEmailSend(id);
		if (!send) return c.json({ error: "No such send." }, 404);
		return c.json({ send });
	});
