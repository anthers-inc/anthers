// SPDX-License-Identifier: Apache-2.0
/**
 * The database-only purge functions, split from `cleanup.ts` because they must load under
 * Node as well as Bun.
 *
 * 🚨 **Playwright's workers run under Node, and an e2e spec that imports `cleanup.ts` dies at
 * worker boot** — `cleanup.ts` registers its high-water sweeps with `beforeAll`/`afterAll`
 * from `bun:test`, which Node cannot load (`bun:` is not a protocol the default ESM loader
 * supports). Found 2026-10-04 on PR #351: `browser-media` failed identically on two runs
 * with "Only URLs with a scheme in: file, data, and node are supported by the default ESM
 * loader. Received protocol 'bun:'" — four errors, one per worker, before a single spec
 * ran, because two authed specs imported `purgeAccountIds` from `cleanup.ts`.
 *
 * These four functions are pure database work — no test-framework imports, nothing that
 * hooks a suite's lifecycle — so they are safe for any runtime that can reach Postgres.
 * `cleanup.ts` re-exports them unchanged, so the dozens of `bun:test` suites that import
 * from `cleanup` are untouched; an e2e spec that needs teardown imports from HERE, and a
 * spec that imports from `cleanup.ts` is the defect this file exists to make visible by
 * type alone — the guard that keeps the split honest is in `e2e-cleanup-imports` (see
 * `apps/web/tests`).
 *
 * The doc comments below moved with their functions from `cleanup.ts`, which carries the
 * standing rule and the ordering argument in its header.
 */

import { db } from "@anthers/db/client";
import {
	abuseReports,
	adminAccountEvents,
	adminAccounts,
	adminSessions,
	badgeCharges,
	charitableLedger,
	comments,
	creatorCredits,
	creatorNettings,
	dmcaNotices,
	hostedAccounts,
	hostedIdentities,
	invoices,
	legalHolds,
	mediaQuarantine,
	mediaScans,
	moderationActions,
	moderationReports,
	outboundEmails,
	poolDistributions,
	poolDistributionWorks,
	posts,
	purchases,
	reviews,
	rightsRequests,
	shipmentComplaints,
	shipments,
	stickers,
	users,
	votes,
	workNotPublishedAppeals,
	workRatingAppeals,
	works,
} from "@anthers/db/schema";
import { and, eq, inArray, or } from "drizzle-orm";

/**
 * Everything a purchase leaves behind that a `set null` would strand.
 *
 * The books, the creator's netting and the shipment a purchase may have bought all outlive
 * the purchase in production, deliberately: a refund does not erase what was paid, and an
 * order that shipped is still an order. In a fixture they are the suite's own litter, and
 * deleting the purchase first strands them where no sweep can name them — measured
 * 2026-10-29, one full run left 19 nettings, 9 shipments and 2 complaints that way.
 */
async function purgePurchaseDependents(purchaseIds: number[]): Promise<void> {
	if (purchaseIds.length === 0) return;
	await db.delete(charitableLedger).where(inArray(charitableLedger.purchaseId, purchaseIds));
	await db.delete(creatorNettings).where(inArray(creatorNettings.purchaseId, purchaseIds));
	await db.delete(shipments).where(inArray(shipments.purchaseId, purchaseIds));
	await db.delete(shipmentComplaints).where(inArray(shipmentComplaints.purchaseId, purchaseIds));
}

/**
 * Remove fixture accounts and everything of theirs that would otherwise survive them.
 *
 * 🚨 **Order is the whole correctness argument.** Every table below reaches its owner through a
 * `set null` column, so each row is findable only while the account still exists. Delete the
 * users first and the rest becomes unreachable litter with no owner to select on — which is
 * exactly why the litter was invisible for the weeks it accumulated.
 *
 * Works go before the account and after the rows that point *at* Works, because deleting a Work
 * cascades its assets, reviews, pages, scans, transcode jobs and share links, but `set null`s
 * the purchases and quarantine findings that have to outlive it.
 */
export async function purgeFixtureAccounts(names: string[]): Promise<void> {
	if (names.length === 0) return;
	// Callers pass the short NAME they gave `createAccount`; the row is keyed on the issued
	// handle `<name>.<suffix>`, whose first label is that name (handle names are one label,
	// so this never collides with a longer name sharing a prefix).
	const wanted = new Set(names);
	const accounts = await db.select({ id: users.id, handle: users.atprotoHandle }).from(users);
	await purgeAccountIds(
		accounts.filter((a) => wanted.has(a.handle.split(".")[0])).map((a) => a.id),
	);
}

/**
 * The same purge, addressed by id.
 *
 * ⚠️ **Handles are normalized, and the name a suite typed is not always the name that was
 * issued** — `localHandleName` rewrites a name the server would refuse and renames an
 * underscore to a dash. Callers that know the user id (which is every caller of
 * `createAccount`, since it returns one) purge by id and sidestep the whole question.
 */
export async function purgeAccountIds(ids: number[]): Promise<void> {
	if (ids.length > 0) {
		const ownedWorks = await db
			.select({ id: works.id })
			.from(works)
			.where(inArray(works.creatorId, ids));
		const workIds = ownedWorks.map((w) => w.id);

		// What they filed.
		await db.delete(moderationReports).where(inArray(moderationReports.reporterId, ids));
		// And what was filed about them — a person report's subject is an account id, and it
		// has no foreign key at all (the subject is polymorphic), so nothing takes it away.
		// ⚠️ Both spellings. A report about an account is stored as `person` in one place and
		// `user` in another, and a cleanup that knew only one left the other behind — which is
		// how `account-export.test.ts` kept littering after every other suite was tidy.
		await db
			.delete(moderationReports)
			.where(
				and(
					inArray(moderationReports.subjectType, ["person", "user"]),
					inArray(moderationReports.subjectId, ids),
				),
			);
		await db.delete(moderationReports).where(inArray(moderationReports.resolvedBy, ids));

		// The operator-side records. Each names an actor rather than belonging to one, which is
		// why every column here is nullable and none of them cascade.
		//
		// ⚠️ **Only `moderation_actions` belongs here, because only its actor is a user.**
		// `legal_holds.placed_by` and `dmca_notices.actor_id` reference `admin_accounts`
		// (`packages/db/src/schema/moderation.ts:274`, `dmca.ts:250`), so a sweep passing user
		// ids either matched nothing or — worse, when a user id happened to equal an admin id —
		// deleted a row some other suite's operator had placed. They are taken by
		// `purgeAdminAccountIds` now, which knows which id space it is holding.
		await db.delete(moderationActions).where(inArray(moderationActions.actorId, ids));
		// The log of what was decided about them is polymorphic and cascades from nothing,
		// so a fixture account's own actions outlive its row unless taken while it is named.
		await db
			.delete(moderationActions)
			.where(
				and(eq(moderationActions.subjectType, "user"), inArray(moderationActions.subjectId, ids)),
			);
		await db
			.delete(abuseReports)
			.where(or(inArray(abuseReports.reporterId, ids), inArray(abuseReports.resolvedBy, ids)));
		await db
			.delete(mediaQuarantine)
			.where(
				or(
					inArray(mediaQuarantine.uploaderId, ids),
					inArray(mediaQuarantine.placedBy, ids),
					inArray(mediaQuarantine.clearedBy, ids),
				),
			);
		// The scan record outlives its uploader by design (`uploader_id` is `set null`), and a
		// fixture's is keyed on a storage key with no Work behind it — litter no later sweep
		// can name once the account is gone. Taken while the uploader still names it.
		await db.delete(mediaScans).where(inArray(mediaScans.uploaderId, ids));

		// What they wrote about somebody else's content. Reviews and comments on their OWN Works
		// cascade when the Work goes, but these are the ones left on other people's.
		await db.delete(comments).where(inArray(comments.userId, ids));
		await db.delete(reviews).where(inArray(reviews.userId, ids));
		// `votes.user_id` is `set null` too, for the same reason reviews is: a departing
		// account must not move everyone else's scores. So a fixture's votes outlive the
		// fixture unless they are taken explicitly, which is the shape of every leak this
		// file exists to stop.
		await db.delete(votes).where(inArray(votes.userId, ids));
		await db.delete(rightsRequests).where(inArray(rightsRequests.userId, ids));
		// The email log is the record of what Anthers sent, and it outlives the account in
		// production for exactly that reason — `user_id` is `set null`. In a fixture the rows
		// are litter, and a full run left sixteen (measured 2026-10-29).
		await db.delete(outboundEmails).where(inArray(outboundEmails.userId, ids));
		await db
			.delete(workRatingAppeals)
			.where(
				or(inArray(workRatingAppeals.creatorId, ids), inArray(workRatingAppeals.resolvedBy, ids)),
			);
		// The rating standard's other appeal, same shape and same reason: its creator reference
		// is set-null, so the row would outlive the fixture account unless it is taken here.
		await db
			.delete(workNotPublishedAppeals)
			.where(
				or(
					inArray(workNotPublishedAppeals.creatorId, ids),
					inArray(workNotPublishedAppeals.resolvedBy, ids),
				),
			);

		// Money. A purchase outlives the Work, the creator and the buyer by design, so it is
		// reachable from none of them once they are gone. The ledger, the netting and the
		// shipment all reach the purchase through `set null`, so dropping the purchase without
		// first taking them does not clean them up — it *orphans* them here, which is how this
		// purge's own pass was the largest single source of residue twice over.
		const ownedPurchases = await db
			.select({ id: purchases.id })
			.from(purchases)
			.where(or(inArray(purchases.buyerId, ids), inArray(purchases.creatorId, ids)));
		const purchaseIds = ownedPurchases.map((p) => p.id);
		await purgePurchaseDependents(purchaseIds);
		await db
			.delete(purchases)
			.where(or(inArray(purchases.buyerId, ids), inArray(purchases.creatorId, ids)));
		await db
			.delete(poolDistributions)
			.where(
				or(inArray(poolDistributions.subscriberId, ids), inArray(poolDistributions.creatorId, ids)),
			);
		// The Work split is the same payment record one level down, with the same set-null
		// columns, so it needs the same delete while the account ids still name it.
		await db
			.delete(poolDistributionWorks)
			.where(
				or(
					inArray(poolDistributionWorks.subscriberId, ids),
					inArray(poolDistributionWorks.creatorId, ids),
				),
			);

		// Settlement's records name their people through `set null` columns for the same reason:
		// an invoice and a credit are the books, and the books outlive the account. An invoice's
		// lines go with it.
		await db
			.delete(creatorCredits)
			.where(or(inArray(creatorCredits.creatorId, ids), inArray(creatorCredits.subscriberId, ids)));
		await db.delete(invoices).where(inArray(invoices.userId, ids));
		// Badge first transactions are a second money rail beside the invoices, and
		// `buyer_id` is `set null` for the same outlive-the-account reason. A suite that
		// exercises them leaves the rows behind unless they are taken here, while the
		// buyer still names them.
		await db.delete(badgeCharges).where(inArray(badgeCharges.buyerId, ids));

		// A Sticker names its giver and its creator through `set null` columns, for the same reason
		// a distribution does, so it outlives both unless it is taken here.
		await db
			.delete(stickers)
			.where(or(inArray(stickers.giverId, ids), inArray(stickers.creatorId, ids)));

		// Anything still pointing at a Work this account owns, before the Work itself goes.
		if (workIds.length > 0) {
			const workPurchaseIds = (
				await db
					.select({ id: purchases.id })
					.from(purchases)
					.where(inArray(purchases.workId, workIds))
			).map((p) => p.id);
			await purgePurchaseDependents(workPurchaseIds);
			await db.delete(purchases).where(inArray(purchases.workId, workIds));
			await db.delete(mediaQuarantine).where(inArray(mediaQuarantine.workId, workIds));
			await db.delete(dmcaNotices).where(inArray(dmcaNotices.workId, workIds));
			await db.delete(abuseReports).where(inArray(abuseReports.workId, workIds));
			// The log of what was done to the Work is polymorphic and cascades from nothing.
			await db
				.delete(moderationActions)
				.where(
					and(
						eq(moderationActions.subjectType, "work"),
						inArray(moderationActions.subjectId, workIds),
					),
				);
		}

		// The content itself. Projects cascade from the account; these two do not.
		await db.delete(works).where(inArray(works.creatorId, ids));
		await db.delete(posts).where(inArray(posts.creatorId, ids));

		// 🚨 **The identities they held, and the DID has to be read while the account still
		// points at it.** `hosted_accounts.user_id` is `set null` and `hosted_identities` has
		// no user column at all, so the moment the `users` rows below go there is no route
		// back to either row — which is exactly the population this sweep was blind to.
		// Measured on 2026-10-29, one full unit run left 698 `hosted_accounts` and 716
		// `hosted_identities` rows behind, an order of magnitude more than every other leak
		// in the database combined.
		//
		// ⚠️ **Deleting a watch row is deliberate here and only here.** In production the list
		// only ever grows, because a row disappearing is itself the alert and removing one is a
		// person's decision. A fixture's identity was never something to watch: it was issued
		// minutes ago on a network that is about to be thrown away.
		const heldIdentities = await db
			.select({ did: hostedAccounts.did })
			.from(hostedAccounts)
			.where(inArray(hostedAccounts.userId, ids));
		const heldDids = heldIdentities.map((row) => row.did);
		if (heldDids.length > 0) {
			await db.delete(hostedAccounts).where(inArray(hostedAccounts.did, heldDids));
			await db.delete(hostedIdentities).where(inArray(hostedIdentities.did, heldDids));
		}

		await db.delete(users).where(inArray(users.id, ids));
	}
}

/**
 * Remove the hosted identity rows an account erasure leaves behind.
 *
 * `eraseAccount` keeps `hosted_accounts` and `hosted_identities` on purpose — in production
 * the identity outlives the person who held it — but a suite asserting that behavior is
 * left with rows no sweep can reach once the account row is gone. The DIDs are handed in at
 * teardown because after the erasure there is no join back to them.
 */
export async function purgeHostedIdentityDids(dids: string[]): Promise<void> {
	if (dids.length === 0) return;
	await db.delete(hostedAccounts).where(inArray(hostedAccounts.did, dids));
	await db.delete(hostedIdentities).where(inArray(hostedIdentities.did, dids));
}

/**
 * Remove admin accounts a suite created, and the operator-side records they filed.
 *
 * The same dependency order as `purgeAccountIds`, and the same class of trap: a hold and a
 * DMCA notice name their operator through a `set null` column that points at
 * `admin_accounts`, not at `users` — an operator is an admin account id. A sweep holding
 * user ids cannot match those columns, so a full run kept leaving the notices and holds
 * behind long after every table looked covered.
 *
 * ⚠️ **Only rows the operator *created* are taken** (`placed_by`, `actor_id`). A column that
 * records what an operator later did to somebody else's record — `lifted_by`, `cleared_by`,
 * `resolved_by` — must not delete the record: the fixture lifted a hold, it did not own it.
 */
export async function purgeAdminAccountIds(ids: number[]): Promise<void> {
	if (ids.length === 0) return;
	await db
		.delete(adminAccountEvents)
		.where(
			or(inArray(adminAccountEvents.accountId, ids), inArray(adminAccountEvents.actorId, ids)),
		);
	await db.delete(adminSessions).where(inArray(adminSessions.accountId, ids));
	// What the operator decided about others is a `set null` column on a polymorphic log;
	// a fixture's operator decisions go with the operator, or nothing can find them once
	// the admin row is deleted.
	await db.delete(moderationActions).where(inArray(moderationActions.adminActorId, ids));
	await db.delete(legalHolds).where(inArray(legalHolds.placedBy, ids));
	await db.delete(dmcaNotices).where(inArray(dmcaNotices.actorId, ids));
	await db.delete(adminAccounts).where(inArray(adminAccounts.id, ids));
}

/**
 * Delete Works by id, with the rows that would otherwise orphan pointing at them.
 *
 * A Work's own variants (`work_assets`, `media_scans`, `work_transcoding_jobs`, `user_library_items`,
 * `work_pages`, share links) cascade. What does not is the dependency-order pass every
 * other sweep in this file already follows: a purchase (outlives the Work in production,
 * not in a fixture), the ledger rows that name it (`SET NULL` would strand them), the
 * quarantine finding, and a moderation report whose subject is the Work.
 *
 * Exported for `work-fixtures.ts`, whose `insertWork` is how most Works arrive in a test
 * at all — a sweep keyed on the account that made the content cannot reach those, which
 * is the finding this exists to answer.
 */
export async function purgeWorkIds(workIds: number[]): Promise<void> {
	if (workIds.length === 0) return;
	const purchasesHere = await db
		.select({ id: purchases.id })
		.from(purchases)
		.where(inArray(purchases.workId, workIds));
	await purgePurchaseDependents(purchasesHere.map((r) => r.id));
	await db.delete(purchases).where(inArray(purchases.workId, workIds));
	await db.delete(mediaQuarantine).where(inArray(mediaQuarantine.workId, workIds));
	// A notice and an abuse report about a Work outlive it by `set null`, so deleting the
	// Work first strands them where no account-scoped sweep can name them.
	await db.delete(dmcaNotices).where(inArray(dmcaNotices.workId, workIds));
	await db.delete(abuseReports).where(inArray(abuseReports.workId, workIds));
	await db
		.delete(moderationReports)
		.where(
			and(eq(moderationReports.subjectType, "work"), inArray(moderationReports.subjectId, workIds)),
		);
	// The log of what was done to the Work, which is polymorphic and cascades from nothing.
	// The suite that took a Work down wrote an action whose subject is the Work, and the
	// action outlived it: measured 2026-10-29, 62 of these were the largest single table
	// left after the account and identity sweeps were fixed.
	await db
		.delete(moderationActions)
		.where(
			and(eq(moderationActions.subjectType, "work"), inArray(moderationActions.subjectId, workIds)),
		);
	await db.delete(works).where(inArray(works.id, workIds));
}

/**
 * Remove reports filed against particular subjects — comments, Works, reviews.
 *
 * For the case `purgeFixtureAccounts` cannot reach: a report filed by an account the suite does
 * not own, or one whose reporter is already gone. The subject columns are polymorphic and carry
 * no foreign key, so deleting the comment or the Work leaves the report behind.
 */
export async function purgeReportsAbout(
	subjectType: "comment" | "review" | "work" | "post" | "person",
	subjectIds: number[],
): Promise<void> {
	const ids = subjectIds.filter((id) => Number.isInteger(id));
	if (ids.length === 0) return;
	await db
		.delete(moderationReports)
		.where(
			and(
				eq(moderationReports.subjectType, subjectType),
				inArray(moderationReports.subjectId, ids),
			),
		);
}
