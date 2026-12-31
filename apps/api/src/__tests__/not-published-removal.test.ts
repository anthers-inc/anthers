// SPDX-License-Identifier: Apache-2.0
/**
 * The rating standard's not-published line, end to end: refusal at release, a recorded
 * removal on a released Work, and the creator's appeal.
 *
 * 🚨 **The boundary this covers is the one above Adult** (the wiki's *Content Standards* §
 * Beyond Adult, Work Is Not Published): content made for the purpose of sexual gratification is
 * not published on Anthers at all, so a Work that reaches the line is refused release with a
 * reason naming the row, and one already out is removed as a STATE — never a delete — with the
 * row and cell that drove it recorded, the creator told, and an appeal that can put it back.
 *
 * ⚠️ **The removal-is-a-state assertion is the load-bearing one.** Everything else would pass
 * against an implementation that deleted the row; so every "it's gone" check is paired with a
 * direct SELECT proving the Work, its rating columns and its record are still in the table.
 */
import { afterAll, beforeAll, describe, expect, it, spyOn } from "bun:test";
import { db } from "@anthers/db/client";
import {
	moderationActions,
	notifications,
	outboundEmails,
	workNotPublishedAppeals,
	works,
} from "@anthers/db/schema";
import { rowsRatedAs } from "@anthers/shared/content-rating-fixtures";
import { and, eq, inArray, like } from "drizzle-orm";
import app from "../index";
import { QUEUES, queue } from "../jobs/queue";
import { releaseScheduled } from "../jobs/release-scheduled";
import { createAccount } from "./account-fixture";
import { type AdminFixture, createAdminFixture } from "./admin-fixture";
import { purgeAccountsCreatedHere, purgeAdminAccountsCreatedHere } from "./cleanup";
import { purgeFixtureAccounts } from "./cleanup.js";
import { enablePayouts } from "./payouts-fixture.js";
import { DB_SETUP_TIMEOUT } from "./setup-timeouts.js";
import { CREATED_CREDIT, insertWork } from "./work-fixtures.js";

// Every account and operator this suite creates is taken back afterward, on success or failure.
purgeAccountsCreatedHere();
purgeAdminAccountsCreatedHere();

const testFetch = app.fetch;
const ORIGIN = "http://localhost:3000";

function req(path: string, options?: RequestInit) {
	return testFetch(new Request(`http://localhost${path}`, options));
}

function post(path: string, cookie: string | undefined, body: unknown) {
	return req(path, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Origin: ORIGIN,
			...(cookie ? { Cookie: cookie } : {}),
		},
		body: JSON.stringify(body),
	});
}

const id = crypto.randomUUID().slice(0, 8);
const creatorName = `npr_c_${id}`;
const strangerName = `npr_s_${id}`;

let creator: { id: number; cookie: string };
let stranger: { id: number; cookie: string };
let operator: AdminFixture;
let sent: Array<{ name: string; data: Record<string, unknown> }> = [];
let sendSpy: ReturnType<typeof spyOn>;
const created: number[] = [];

/** Every row *None*, apart from what `over` marks. */
const rows = (over: Record<string, string> = {}) => ({
	violence: "none",
	"sexual-themes": "none",
	"substance-use": "none",
	"self-harm": "none",
	horror: "none",
	language: "none",
	...over,
});

/** The matrix with the sexual-content row answered at the line, everything else *None*. */
const atTheLine = () => rows({ "sexual-themes": "not-published" });

async function signUp(username: string) {
	const account = await createAccount(username);
	await enablePayouts(username);
	return { id: account.userId as number, cookie: account.cookie };
}

/**
 * A private text Work, created through the route so every default a real Work gets is there.
 * Nothing here needs media, and media needs pg-boss.
 */
async function createWork(body: Record<string, unknown> = {}): Promise<number> {
	const res = await post("/api/content/works", creator.cookie, {
		type: "text",
		title: `Not-published fixture ${id}`,
		bodyHtml: "<p>A fixture.</p>",
		credits: CREATED_CREDIT,
		...body,
	});
	expect(res.status).toBe(201);
	const workId = (await res.json()).work.id;
	created.push(workId);
	return workId;
}

function patch(workId: number, body: Record<string, unknown>) {
	return req(`/api/content/works/${workId}`, {
		method: "PATCH",
		headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: creator.cookie },
		body: JSON.stringify(body),
	});
}

/** A released Work anyone may open, rated General, which an operator can then remove. */
async function releasedWork(title = `Not-published release ${id}`): Promise<number> {
	const workId = await createWork({
		title,
		maturityRows: rowsRatedAs("general"),
		access: [{ threshold: 0, allow: true, price: "0" }],
	});
	const res = await patch(workId, { visibility: "released" });
	expect(res.status).toBe(200);
	return workId;
}

/** The operator's correction at the not-published cell — the removal. */
function remove(workId: number, note = "made for the purpose of arousal") {
	return post("/api/admin/works/rating", operator.cookie, {
		workId,
		row: "sexual-themes",
		cell: "not-published",
		note,
	});
}

async function reload(workId: number) {
	const [row] = await db.select().from(works).where(eq(works.id, workId));
	return row;
}

async function searchTitles(query: string): Promise<string[]> {
	const res = await req(`/api/search?q=${encodeURIComponent(query)}&type=work&limit=20`, {
		headers: { Cookie: stranger.cookie },
	});
	expect(res.status).toBe(200);
	return ((await res.json()).results as { title: string }[]).map((hit) => hit.title);
}

beforeAll(async () => {
	creator = await signUp(creatorName);
	stranger = await signUp(strangerName);
	operator = await createAdminFixture(`npr-operator-${id}`);
	sendSpy = spyOn(queue, "send").mockImplementation((async (name: string, data: unknown) => {
		sent.push({ name, data: data as Record<string, unknown> });
		return "job";
	}) as typeof queue.send);
}, DB_SETUP_TIMEOUT);

// In `afterAll` so it runs on a bail as well as a pass. Appeals cascade with the Work and the
// moderation actions do not — the subject is polymorphic and carries no key — so those go by hand.
afterAll(async () => {
	sendSpy.mockRestore();
	if (created.length > 0) {
		await db
			.delete(moderationActions)
			.where(
				and(
					eq(moderationActions.subjectType, "work"),
					inArray(moderationActions.subjectId, created),
				),
			);
		await db.delete(works).where(inArray(works.id, created));
	}
	await purgeFixtureAccounts([creatorName, strangerName]);
});

describe("release is refused at the not-published line, naming the row", () => {
	it("refuses a Work whose sexual-content row is answered at the line", async () => {
		const workId = await createWork({ maturityRows: atTheLine() });
		const res = await patch(workId, { visibility: "released" });
		expect(res.status).toBe(409);
		const body = (await res.json()) as { code: string; error: string; row: string };
		expect(body.code).toBe("maturity_not_published");
		// The reason NAMES the row — the wiki's *Rating Standard* is the table the creator
		// answers, and "which answer put it there" is the one thing they can act on.
		expect(body.row).toBe("sexual-themes");
		expect(body.error).toContain("Sexual Content");
		expect(body.error).toContain("not-published line");

		const row = await reload(workId);
		expect(row.visibility).toBe("private");
		// The answer was stored, not discarded: release refusing never costs the creator it.
		expect(row.maturityRows).toMatchObject({ "sexual-themes": "not-published" });
		// And it adds up to no rating at all: a Work at the line carries none.
		expect(row.maturity).toBe("unrated");
	});

	it("refuses it on the visual grid too, and stores no rating", async () => {
		const workId = await createWork({ type: "game", maturityRows: atTheLine() });
		const res = await patch(workId, { visibility: "released" });
		expect(res.status).toBe(409);
		expect((await res.json()).code).toBe("maturity_not_published");
		expect((await reload(workId)).maturity).toBe("unrated");
	});

	it("refuses a creator answering a released Work's row at the line, and says to make it private", async () => {
		// 🚨 A released Work may not be answered at the line in place: the answer's consequence
		// is the removal, which is an operator's act with a record and an appeal — a save that
		// stored the answer would leave the Work listed while its own matrix says it is not
		// published here. Refused before anything is written.
		const workId = await releasedWork();
		const refused = await patch(workId, { maturityRows: atTheLine() });
		expect(refused.status).toBe(409);
		const body = (await refused.json()) as { code: string; row: string };
		expect(body.code).toBe("maturity_not_published");
		expect(body.row).toBe("sexual-themes");
		let row = await reload(workId);
		expect(row.visibility).toBe("released");
		expect(row.maturityRows).toMatchObject({ "sexual-themes": "none" });

		// Making it private is the way to save the answer, and then release refuses it.
		const privated = await patch(workId, { maturityRows: atTheLine(), visibility: "private" });
		expect(privated.status).toBe(200);
		row = await reload(workId);
		expect(row.maturityRows).toMatchObject({ "sexual-themes": "not-published" });

		const release = await patch(workId, { visibility: "released" });
		expect(release.status).toBe(409);
		expect((await release.json()).code).toBe("maturity_not_published");
	});

	it("the scheduled-release sweep gives the schedule up and tells the creator", async () => {
		// 🚨 The sweep releases with nobody making a request, so the condition has to live in
		// `releaseRefusal` and not in the route. It resolves as the creator's to fix, so the
		// schedule is cleared rather than waited on.
		const row = await insertWork({
			creatorId: creator.id,
			type: "text",
			visibility: "private",
			// A body, because an empty piece of writing refuses release on its own account
			// before the rating is ever read.
			bodyHtml: "<p>A fixture.</p>",
			maturityRows: atTheLine(),
		});
		const at = new Date(Date.now() - 60_000);
		await db.update(works).set({ scheduledReleaseAt: at }).where(eq(works.id, row.id));

		await releaseScheduled();

		const stored = await reload(row.id);
		expect(stored.visibility).toBe("private");
		expect(stored.scheduledReleaseAt).toBeNull();

		const [notice] = await db
			.select()
			.from(notifications)
			.where(
				and(
					eq(notifications.userId, creator.id),
					eq(notifications.dedupeKey, `scheduled-release-refused:${row.id}:${at.toISOString()}`),
				),
			);
		expect(notice).toBeDefined();
		expect(notice.body).toContain("Sexual Content");
		expect(notice.body).toContain("not-published line");
	});
});

describe("an operator removes a released Work at the line", () => {
	let workId: number;
	let title: string;

	beforeAll(async () => {
		title = `Not-published removal ${id}`;
		workId = await releasedWork(title);
	});

	it("records the removal as a state on the Work, with the row and cell that drove it", async () => {
		sent = [];
		const res = await remove(workId, "The work is made for the purpose of arousal.");
		expect(res.status).toBe(200);
		const body = (await res.json()) as { removed: boolean };
		expect(body.removed).toBe(true);

		// The state, not a delete: the row is still there with its rating columns and its date.
		const row = await reload(workId);
		expect(row).toBeDefined();
		expect(row.notPublishedAt).toBeInstanceOf(Date);
		expect(row.visibility).toBe("released");
		expect(row.maturity).toBe("general");
		expect(row.releasedAt).toBeInstanceOf(Date);

		// The log row: a `hide` whose reason names which kind of stopping it was, carrying the
		// row of the standard's table and the cell it landed in.
		const actions = await db
			.select()
			.from(moderationActions)
			.where(
				and(eq(moderationActions.subjectType, "work"), eq(moderationActions.subjectId, workId)),
			);
		const removalAction = actions.find((a) => a.action === "hide");
		expect(removalAction).toBeDefined();
		expect(removalAction?.reason).toBe("not-published");
		expect(removalAction?.ratingRow).toBe("sexual-themes");
		expect(removalAction?.ratingCell).toBe("not-published");
		expect(removalAction?.adminActorId).toBe(operator.id);
		expect(removalAction?.note).toBe("The work is made for the purpose of arousal.");

		// And the listing is asked to come down with it.
		expect(sent.some((s) => s.name === QUEUES.SYNC_WORK_LISTING && s.data.workId === workId)).toBe(
			true,
		);
	});

	it("takes the Work out of public reach, denying a stranger and a signed-out visitor alike", async () => {
		// 🚨 A denial that reaches everyone, on the takedown's footing: material Anthers may
		// not publish may not be delivered to anybody.
		for (const headers of [{ Cookie: stranger.cookie }, undefined]) {
			const res = await req(`/api/content/works/${workId}`, headers ? { headers } : undefined);
			expect(res.status).toBe(200);
			const body = (await res.json()) as {
				work: { access: { canAccess: boolean; reason: string } };
			};
			expect(body.work.access.canAccess).toBe(false);
			expect(body.work.access.reason).toBe("not_published");
		}
	});

	it("leaves every listing it was in", async () => {
		// Search is a listing and carries the same filters a taken-down Work is subject to.
		expect(await searchTitles(title)).not.toContain(title);
	});

	it("tells the creator, and points them at the appeal", async () => {
		const [note] = await db
			.select()
			.from(notifications)
			.where(
				and(
					eq(notifications.userId, creator.id),
					eq(notifications.kind, "work_not_published_removed"),
					like(notifications.dedupeKey, `not-published-removed:${workId}:%`),
				),
			);
		expect(note).toBeDefined();
		expect(note.category).toBe("essential");
		expect(note.body).toContain("Sexual Content");
		expect(note.body).toContain("appeal");
		// The stored outbound-email row is the evidence that the mail was decided on and
		// handed to the provider, keyed on the notification's own dedupe key.
		const [mail] = await db
			.select()
			.from(outboundEmails)
			.where(eq(outboundEmails.dedupeKey, `notification:${note.dedupeKey}`));
		expect(mail).toBeDefined();
		expect(mail.recipient).toBe(`${creatorName}@example.com`);
		expect(mail.kind).toBe("notification");
	});

	it("keeps a removed private Work unreleasable, and says an appeal is the way back", async () => {
		// An operator's removal is not only about released Works: a draft an operator judged at
		// the line cannot be released either until the removal is lifted.
		const draft = await createWork({ maturityRows: rowsRatedAs("general") });
		expect((await remove(draft)).status).toBe(200);
		expect((await reload(draft)).notPublishedAt).toBeInstanceOf(Date);

		const res = await patch(draft, { visibility: "released" });
		expect(res.status).toBe(409);
		const body = (await res.json()) as { code: string; error: string };
		expect(body.code).toBe("not_published_removed");
		expect(body.error).toContain("appeal");
		expect((await reload(draft)).visibility).toBe("private");
	});

	it("says nothing about the Work to a creator who tries to delete it", async () => {
		// Its media and its record are what an appeal reads, and what a granted appeal puts
		// back — the same silent 404 a taken-down Work answers.
		const res = await req(`/api/content/works/${workId}`, {
			method: "DELETE",
			headers: { Cookie: creator.cookie, Origin: ORIGIN },
		});
		expect(res.status).toBe(404);
		expect((await reload(workId)).notPublishedAt).toBeInstanceOf(Date);
	});

	describe("the creator's appeal", () => {
		let appealId: number;

		it("is filed against the removal", async () => {
			const res = await post(`/api/content/works/${workId}/not-published-appeals`, creator.cookie, {
				statement: "This is a dark romance with no explicit material in it.",
			});
			expect(res.status).toBe(201);
			const { appeal } = (await res.json()) as {
				appeal: { id: number; status: string; statement: string; workId: number };
			};
			appealId = appeal.id;
			expect(appeal.status).toBe("open");
			expect(appeal.workId).toBe(workId);
			expect(appeal.statement).toContain("dark romance");
		});

		it("refuses a second open appeal on the same Work", async () => {
			const res = await post(`/api/content/works/${workId}/not-published-appeals`, creator.cookie, {
				statement: "Saying the same thing again in a second row in the queue.",
			});
			expect(res.status).toBe(409);
			expect((await res.json()).code).toBe("already_open");
		});

		it("refuses an empty argument", async () => {
			const res = await post(`/api/content/works/${workId}/not-published-appeals`, creator.cookie, {
				statement: "too short",
			});
			expect(res.status).toBe(400);
		});

		it("is not filable by anyone but the Work's creator", async () => {
			const res = await post(
				`/api/content/works/${workId}/not-published-appeals`,
				stranger.cookie,
				{
					statement: "Somebody else's work, and not my argument to make.",
				},
			);
			expect(res.status).toBe(404);
		});

		it("is refused on a Work that has not been removed, pointing at the editor", async () => {
			const live = await releasedWork(`Not-published live ${id}`);
			const res = await post(`/api/content/works/${live}/not-published-appeals`, creator.cookie, {
				statement: "There is nothing to appeal about this one.",
			});
			expect(res.status).toBe(409);
			expect((await res.json()).code).toBe("not_removed");
		});

		it("carries the removal and the Work's rows into the operator queue", async () => {
			const res = await req("/api/admin/not-published-appeals", {
				headers: { Cookie: operator.cookie },
			});
			expect(res.status).toBe(200);
			const body = (await res.json()) as {
				appeals: {
					id: number;
					workId: number;
					workTitle: string;
					workNotPublishedAt: string | null;
					workRows: Record<string, string>;
					removal: {
						note: string;
						actor: string | null;
						createdAt: string;
						row: string | null;
						cell: string | null;
					} | null;
				}[];
				total: number;
				limit: number;
			};
			expect(body.limit).toBe(100);
			expect(body.total).toBeGreaterThanOrEqual(body.appeals.length);
			const queued = body.appeals.find((entry) => entry.id === appealId);
			expect(queued).toBeDefined();
			expect(queued?.workTitle).toBe(title);
			expect(queued?.workNotPublishedAt).not.toBeNull();
			expect(queued?.workRows).toMatchObject({ "sexual-themes": "none" });
			expect(queued?.removal).not.toBeNull();
			expect(queued?.removal?.row).toBe("sexual-themes");
			expect(queued?.removal?.cell).toBe("not-published");
			expect(queued?.removal?.note).toContain("arousal");
			expect(queued?.removal?.actor?.startsWith("npr-operator-")).toBe(true);
		});

		it("refuses an upheld appeal with no answer, and leaves it open", async () => {
			// 🚨 The console waits for a note, but the server refuses it a second time: an
			// appeal refused with no answer teaches people not to file one.
			const res = await post("/api/admin/not-published-appeals/resolve", operator.cookie, {
				appealId,
				outcome: "upheld",
				note: "   ",
			});
			expect(res.status).toBe(400);
			expect((await res.json()).code).toBe("note_required");
			const [stored] = await db
				.select()
				.from(workNotPublishedAppeals)
				.where(eq(workNotPublishedAppeals.id, appealId));
			expect(stored.status).toBe("open");
			expect(stored.resolutionNote).toBe("");
		});

		it("grants it, restoring the Work to reach and listings", async () => {
			const res = await post("/api/admin/not-published-appeals/resolve", operator.cookie, {
				appealId,
				outcome: "granted",
				note: "Accepted: the work is a romance and does not reach the line.",
			});
			expect(res.status).toBe(200);
			const body = (await res.json()) as { outcome: string; restored: boolean };
			expect(body.outcome).toBe("granted");
			expect(body.restored).toBe(true);

			const row = await reload(workId);
			expect(row.notPublishedAt).toBeNull();
			expect(row.visibility).toBe("released");

			// Back in reach, and back in the listings it left.
			const page = await req(`/api/content/works/${workId}`, {
				headers: { Cookie: stranger.cookie },
			});
			expect(page.status).toBe(200);
			const seen = (await page.json()) as { work: { access: { canAccess: boolean } } };
			expect(seen.work.access.canAccess).toBe(true);
			expect(await searchTitles(title)).toContain(title);

			// The record reads as the sequence of decisions actually taken: the hide, then the
			// restore a granted appeal writes beside it, and the appeal keeps its answer.
			const actions = await db
				.select()
				.from(moderationActions)
				.where(
					and(eq(moderationActions.subjectType, "work"), eq(moderationActions.subjectId, workId)),
				);
			expect(actions.map((a) => a.action).sort()).toEqual(["hide", "restore"]);
			const [stored] = await db
				.select()
				.from(workNotPublishedAppeals)
				.where(eq(workNotPublishedAppeals.id, appealId));
			expect(stored.status).toBe("granted");
			expect(stored.resolvedBy).toBe(operator.id);
			expect(stored.resolutionNote).toContain("romance");
		});

		it("cannot be resolved twice", async () => {
			const res = await post("/api/admin/not-published-appeals/resolve", operator.cookie, {
				appealId,
				outcome: "granted",
			});
			expect(res.status).toBe(404);
		});
	});
});

describe("upholding a removal appeal leaves the Work down", () => {
	it("keeps the Work removed and the answer on the record", async () => {
		const workId = await releasedWork(`Not-published uphold ${id}`);
		expect((await remove(workId)).status).toBe(200);
		const filed = await post(`/api/content/works/${workId}/not-published-appeals`, creator.cookie, {
			statement: "This is a slow-burn adult novel and nothing more.",
		});
		expect(filed.status).toBe(201);
		const { appeal } = (await filed.json()) as { appeal: { id: number } };

		const res = await post("/api/admin/not-published-appeals/resolve", operator.cookie, {
			appealId: appeal.id,
			outcome: "upheld",
			note: "The work is explicit throughout and is made for arousal.",
		});
		expect(res.status).toBe(200);
		expect((await res.json()).restored).toBe(false);

		const row = await reload(workId);
		expect(row.notPublishedAt).toBeInstanceOf(Date);
		const [stored] = await db
			.select()
			.from(workNotPublishedAppeals)
			.where(eq(workNotPublishedAppeals.id, appeal.id));
		expect(stored.status).toBe("upheld");
		expect(stored.resolutionNote).toContain("arousal");

		// The creator reads the answer back through the appeal history route.
		const history = await req(`/api/content/works/${workId}/not-published-appeals`, {
			headers: { Cookie: creator.cookie },
		});
		expect(history.status).toBe(200);
		const listed = (
			(await history.json()).appeals as { id: number; resolutionNote: string }[]
		).find((entry) => entry.id === appeal.id);
		expect(listed?.resolutionNote).toContain("arousal");
	});
});

describe("the operator surface is gated like the rest of the console", () => {
	it("401s an unauthenticated caller and a signed-in Anthers account", async () => {
		expect((await req("/api/admin/not-published-appeals")).status).toBe(401);
		expect(
			(await req("/api/admin/not-published-appeals", { headers: { Cookie: stranger.cookie } }))
				.status,
		).toBe(401);
	});

	it("401s an Anthers account on the resolve route too", async () => {
		const res = await post("/api/admin/not-published-appeals/resolve", stranger.cookie, {
			appealId: 1,
			outcome: "granted",
		});
		expect(res.status).toBe(401);
	});
});
