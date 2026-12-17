// SPDX-License-Identifier: Apache-2.0
/**
 * The Admin console's status and infrastructure reads — the operator side of `/health`,
 * the error tracker's issues, and the status sampler's record with the outside check's
 * heartbeat. All three sit behind the same admin gate as every other operator route, and
 * the health read carries the numbers the public status page deliberately drops.
 *
 * The error fixtures carry the suite's own fingerprint prefix and are deleted in `afterAll`
 * on success or failure; the heartbeat row this suite inserts carries its own fingerprint
 * under the reserved `heartbeat:` prefix and is excluded from the issue list by design.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { db } from "@anthers/db/client";
import { errorEvents } from "@anthers/db/schema";
import { like } from "drizzle-orm";
import app from "../index";
import { ERROR_ISSUE_LIMIT, type ErrorIssueList, readErrorIssues } from "../services/error-tracker";
import { queueDepthsFromRows } from "../services/health";
import { readHeartbeatState } from "../services/heartbeat";
import { createAccount } from "./account-fixture";
import { createAdminFixture } from "./admin-fixture";
import { purgeAccountsCreatedHere, purgeAdminAccountsCreatedHere } from "./cleanup";
import { DB_SETUP_TIMEOUT } from "./setup-timeouts.js";

purgeAccountsCreatedHere();
purgeAdminAccountsCreatedHere();

const testFetch = app.fetch;
const ADMIN_HOST = "http://admin.anthers.test";
const SITE_HOST = "http://anthers.test";
const MARK = "admin-status-test";
const HEALTH_PATH = "/api/admin/infrastructure/health";
const ERRORS_PATH = "/api/admin/infrastructure/errors";
const STATUS_PATH = "/api/admin/infrastructure/status";

let savedAdminUrl: string | undefined;
let adminCookie: string;
let plainCookie: string;

const now = new Date();
const apiFirstSeen = new Date(now.getTime() - 3 * 60 * 60 * 1000);
const apiLastSeen = new Date(now.getTime() - 60 * 1000);
const browserLastSeen = new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000);

function req(path: string, options?: RequestInit) {
	return testFetch(new Request(`${ADMIN_HOST}${path}`, options));
}

beforeAll(async () => {
	savedAdminUrl = process.env.ADMIN_URL;
	process.env.ADMIN_URL = ADMIN_HOST;

	adminCookie = (await createAdminFixture("status")).cookie;
	plainCookie = (await createAccount(`status_visitor_${crypto.randomUUID().slice(0, 8)}`)).cookie;

	await db.insert(errorEvents).values([
		{
			fingerprint: `${MARK}:api`,
			source: "api",
			message: "TypeError: admin status test api issue",
			count: 4,
			release: "v-test",
			firstSeenAt: apiFirstSeen,
			lastSeenAt: apiLastSeen,
			sampleContext: { route: "/api/works/[id]", method: "GET" },
		},
		{
			fingerprint: `${MARK}:browser`,
			source: "browser",
			message: "admin status test browser issue",
			count: 2,
			release: "v-test",
			firstSeenAt: browserLastSeen,
			lastSeenAt: browserLastSeen,
			sampleContext: null,
		},
		{
			fingerprint: `heartbeat:${MARK}`,
			source: "worker",
			message: "admin status test heartbeat row",
			count: 99,
			release: "v-test",
			firstSeenAt: now,
			lastSeenAt: now,
			sampleContext: null,
		},
	]);
}, DB_SETUP_TIMEOUT);

afterAll(async () => {
	await db.delete(errorEvents).where(like(errorEvents.fingerprint, `${MARK}:%`));
	await db.delete(errorEvents).where(like(errorEvents.fingerprint, `heartbeat:${MARK}%`));
	if (savedAdminUrl === undefined) delete process.env.ADMIN_URL;
	else process.env.ADMIN_URL = savedAdminUrl;
});

describe("The admin status reads' gate", () => {
	for (const path of [HEALTH_PATH, ERRORS_PATH, STATUS_PATH]) {
		it(`${path} rejects unauthenticated requests with 401`, async () => {
			expect((await req(path)).status).toBe(401);
		});

		it(`${path} refuses a signed-in Anthers account, whose session cookie is not an admin session`, async () => {
			const res = await req(path, { headers: { Cookie: plainCookie } });
			expect(res.status).toBe(401);
		});

		it(`${path} does not advertise the surface off the admin host (404, not 401)`, async () => {
			const res = await testFetch(
				new Request(`${SITE_HOST}${path}`, { headers: { Cookie: adminCookie } }),
			);
			expect(res.status).toBe(404);
		});
	}
});

describe("GET /api/admin/infrastructure/health", () => {
	it("returns probe timings, the memory reading, queue depths and the alarm line", async () => {
		const res = await req(HEALTH_PATH, { headers: { Cookie: adminCookie } });
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			state: string;
			components: Record<string, { state: string; ms?: number; detail?: string }>;
			queueDepths?: {
				name: string;
				waiting: number;
				retry: number;
				active: number;
				failed: number;
			}[];
			memory: {
				rssBytes: number;
				limitBytes: number | null;
				ratio: number | null;
				sampledAt: string;
			};
			checkedAt: string;
			memoryAlertRatio: number;
		};
		expect(["operational", "degraded", "down"]).toContain(body.state);
		expect(typeof body.components.database?.ms).toBe("number");
		expect(["operational", "degraded", "down"]).toContain(body.components.jobQueue?.state);
		expect(typeof body.components.jobQueue?.ms).toBe("number");
		expect(body.memory.rssBytes).toBeGreaterThan(0);
		expect(typeof body.memory.sampledAt).toBe("string");
		expect(body.memoryAlertRatio).toBe(0.85);
		expect(typeof body.checkedAt).toBe("string");
		// The depth list is present whenever the queue answered — a missing one is the
		// queue being unreachable, never an empty list.
		if (body.components.jobQueue?.state !== "down") {
			expect(Array.isArray(body.queueDepths)).toBe(true);
			for (const depth of body.queueDepths ?? []) {
				expect(depth.waiting + depth.retry + depth.active + depth.failed).toBeGreaterThan(0);
			}
		}
	});

	it("folds pg-boss state counts into depths, dropping idle queues and sorting by name", () => {
		expect(
			queueDepthsFromRows([
				{ name: "worker", state: "active", n: 2 },
				{ name: "worker", state: "failed", n: 1 },
				{ name: "idle", state: "completed", n: 5 },
				{ name: "audio", state: "created", n: 3 },
				{ name: "audio", state: "retry", n: 1 },
			]),
		).toEqual([
			{ name: "audio", waiting: 3, retry: 1, active: 0, failed: 0 },
			{ name: "worker", waiting: 0, retry: 0, active: 2, failed: 1 },
		]);
	});
});

describe("GET /api/admin/infrastructure/errors", () => {
	it("lists tracked issues with source, count, times and route, and excludes heartbeat rows", async () => {
		const res = await req(ERRORS_PATH, { headers: { Cookie: adminCookie } });
		expect(res.status).toBe(200);
		const body = (await res.json()) as ErrorIssueList;
		expect(body.limit).toBe(ERROR_ISSUE_LIMIT);

		const apiIssue = body.issues.find(
			(issue) => issue.message === "TypeError: admin status test api issue",
		);
		expect(apiIssue).toMatchObject({
			source: "api",
			count: 4,
			release: "v-test",
			route: "/api/works/[id]",
		});
		expect(apiIssue && new Date(apiIssue.firstSeenAt).toISOString()).toBe(
			apiFirstSeen.toISOString(),
		);
		expect(apiIssue && new Date(apiIssue.lastSeenAt).toISOString()).toBe(apiLastSeen.toISOString());

		const browserIssue = body.issues.find(
			(issue) => issue.message === "admin status test browser issue",
		);
		expect(browserIssue).toMatchObject({ source: "browser", count: 2, route: null });
		expect(body.issues.some((issue) => issue.message === "admin status test heartbeat row")).toBe(
			false,
		);
		expect(body.issues.indexOf(apiIssue!)).toBeLessThan(body.issues.indexOf(browserIssue!));

		expect(body.summary.total).toBeGreaterThanOrEqual(2);
		expect(body.summary.seenLast24h).toBeGreaterThanOrEqual(1);
		expect(body.summary.bySource.api).toBeGreaterThanOrEqual(1);
	});

	it("caps the row list while the summary keeps the total", async () => {
		const cut = await readErrorIssues(1);
		expect(cut.issues).toHaveLength(1);
		expect(cut.limit).toBe(1);
		expect(cut.summary.total).toBeGreaterThanOrEqual(2);
	});
});

describe("GET /api/admin/infrastructure/status", () => {
	it("returns the outside check's heartbeat and the 90-day status record", async () => {
		const res = await req(STATUS_PATH, { headers: { Cookie: adminCookie } });
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			heartbeat: { state: string; lastReportAt: string | null; detail?: string };
			history: {
				windowDays: number;
				since: string | null;
				components: Array<{
					component: string;
					name: string;
					uptimePct: number | null;
					days: unknown[];
				}>;
				incidents: unknown[];
				generatedAt: string;
			};
		};
		const expected = await readHeartbeatState();
		expect(body.heartbeat.state).toBe(expected.state);
		expect(body.heartbeat.lastReportAt).toBe(expected.lastReportAt);
		expect(body.history.windowDays).toBe(90);
		expect(Array.isArray(body.history.components)).toBe(true);
		expect(Array.isArray(body.history.incidents)).toBe(true);
		expect(typeof body.history.generatedAt).toBe("string");
		for (const component of body.history.components) {
			expect(component.days).toHaveLength(90);
		}
	});
});
