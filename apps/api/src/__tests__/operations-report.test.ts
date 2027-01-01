// SPDX-License-Identifier: Apache-2.0
/**
 * The daily operations report decides when to interrupt the operator, and the tests
 * assert that decision: silence on healthy days and below-threshold readings, and one
 * clear email when a threshold crosses or a read fails.
 *
 * The suite injects both reads and the sender, so it never manufactures connection
 * pressure, touches production tables, or mails anybody.
 */
import { describe, expect, it } from "bun:test";
import type { ConnectionCensus } from "../jobs/connection-census.js";
import { FREE_SLOT_MARGIN } from "../jobs/connection-census.js";
import { CRON_SCHEDULES, QUEUES } from "../jobs/queue.js";
import {
	FAILED_ALERT_THRESHOLD,
	QUEUE_FAILURE_WINDOW_HOURS,
	type QueueFailureSummary,
	RETRY_ALERT_THRESHOLD,
} from "../jobs/queue-health.js";
import {
	captureOperationsSnapshot,
	evaluateOperations,
	type OperationsSnapshot,
	renderOperationsReport,
	runOperationsReport,
} from "../services/operations-report.js";

const NOW = new Date("2026-12-21T06:10:00.000Z");

const HEALTHY_CENSUS: ConnectionCensus = {
	maxConnections: 25,
	reserved: 3,
	usable: 22,
	used: 9,
	free: 13,
	byPool: {
		"pg-boss pools": 5,
		"postgres-js (app queries)": 4,
	},
};

const LOW_CENSUS: ConnectionCensus = {
	...HEALTHY_CENSUS,
	used: 20,
	free: 2,
	byPool: {
		"pg-boss pools": 12,
		"postgres-js (app queries)": 8,
	},
};

const ONE_FAILED_QUEUE: QueueFailureSummary[] = [{ queue: "settle-cycle", failed: 1, retry: 0 }];

function snapshotOf(overrides: Partial<OperationsSnapshot> = {}): OperationsSnapshot {
	return {
		at: NOW,
		connections: HEALTHY_CENSUS,
		connectionsError: null,
		queues: [],
		queuesError: null,
		...overrides,
	};
}

function throwingRead(message: string): () => Promise<never> {
	return async () => {
		throw new Error(message);
	};
}

describe("captureOperationsSnapshot", () => {
	it("keeps both readings when both succeed", async () => {
		const snapshot = await captureOperationsSnapshot(NOW, {
			census: async () => HEALTHY_CENSUS,
			queues: async () => ONE_FAILED_QUEUE,
		});
		expect(snapshot.at).toBe(NOW);
		expect(snapshot.connections).toEqual(HEALTHY_CENSUS);
		expect(snapshot.queues).toEqual(ONE_FAILED_QUEUE);
		expect(snapshot.connectionsError).toBeNull();
		expect(snapshot.queuesError).toBeNull();
	});

	it("reports the side that failed without dropping the side that answered", async () => {
		const snapshot = await captureOperationsSnapshot(NOW, {
			census: throwingRead("cluster refused the read"),
			queues: async () => ONE_FAILED_QUEUE,
		});
		expect(snapshot.connections).toBeNull();
		expect(snapshot.connectionsError).toBe("cluster refused the read");
		expect(snapshot.queues).toEqual(ONE_FAILED_QUEUE);

		const queuesDown = await captureOperationsSnapshot(NOW, {
			census: async () => HEALTHY_CENSUS,
			queues: throwingRead("pgboss.job is missing"),
		});
		expect(queuesDown.connections).toEqual(HEALTHY_CENSUS);
		expect(queuesDown.queues).toBeNull();
		expect(queuesDown.queuesError).toBe("pgboss.job is missing");
	});
});

describe("evaluateOperations", () => {
	it("stays quiet on a healthy snapshot", () => {
		const assessment = evaluateOperations(snapshotOf());
		expect(assessment.alert).toBeFalse();
		expect(assessment.findings).toEqual([]);
		expect(assessment.subjectParts).toEqual([]);
		expect(assessment.alarmingQueues).toEqual([]);
	});

	it("stays quiet on sub-threshold retries in a single queue", () => {
		const assessment = evaluateOperations(
			snapshotOf({
				queues: [{ queue: "sync-work-listing", failed: 0, retry: RETRY_ALERT_THRESHOLD - 1 }],
			}),
		);
		expect(assessment.alert).toBeFalse();
	});

	it("stays quiet when free connections sit exactly at the alarm margin", () => {
		const assessment = evaluateOperations(
			snapshotOf({
				connections: {
					...HEALTHY_CENSUS,
					used: 22 - FREE_SLOT_MARGIN,
					free: FREE_SLOT_MARGIN,
				},
			}),
		);
		expect(assessment.alert).toBeFalse();
	});

	it("alerts when free connections fall below the margin", () => {
		const assessment = evaluateOperations(snapshotOf({ connections: LOW_CENSUS }));
		expect(assessment.alert).toBeTrue();
		expect(assessment.subjectParts[0]).toContain("connections near limit (20 of 22 in use)");
	});

	it("alerts on a single failed job", () => {
		const assessment = evaluateOperations(
			snapshotOf({
				queues: [{ queue: "settle-cycle", failed: FAILED_ALERT_THRESHOLD, retry: 0 }],
			}),
		);
		expect(assessment.alert).toBeTrue();
		expect(assessment.subjectParts).toEqual(["queues: settle-cycle (1 failed)"]);
	});

	it("alerts when a retry burst reaches the retry threshold", () => {
		const assessment = evaluateOperations(
			snapshotOf({
				queues: [{ queue: "sync-work-listing", failed: 0, retry: RETRY_ALERT_THRESHOLD }],
			}),
		);
		expect(assessment.alert).toBeTrue();
		expect(assessment.subjectParts).toEqual([
			`queues: sync-work-listing (${RETRY_ALERT_THRESHOLD} retrying)`,
		]);
	});

	it("alerts when either read fails even though the other side is healthy", () => {
		const censusDown = evaluateOperations(
			snapshotOf({ connections: null, connectionsError: "refused", queues: [] }),
		);
		expect(censusDown.alert).toBeTrue();
		expect(censusDown.subjectParts).toEqual(["connections unreadable"]);

		const queuesDown = evaluateOperations(
			snapshotOf({ connections: HEALTHY_CENSUS, queues: null, queuesError: "gone" }),
		);
		expect(queuesDown.alert).toBeTrue();
		expect(queuesDown.subjectParts).toEqual(["queues unreadable"]);
	});
});

describe("renderOperationsReport", () => {
	it("names each failing queue with its own counts rather than summing across queues", async () => {
		const snapshot = await captureOperationsSnapshot(NOW, {
			census: async () => HEALTHY_CENSUS,
			queues: async () => [
				{ queue: "settle-cycle", failed: 1, retry: 0 },
				{ queue: "sync-work-listing", failed: 2, retry: 1 },
				{ queue: "redact-records", failed: 4, retry: 0 },
			],
		});
		const report = renderOperationsReport(snapshot);
		// 7 failed jobs in total, but the subject must never present that combined figure.
		expect(report.subject).not.toContain("7 failed");
		expect(report.subject).toBe(
			"Anthers operations — 2026-12-21: queues: redact-records (4 failed), settle-cycle (1 failed), and 1 more",
		);
		expect(report.html).toContain("Queue settle-cycle has 1 failed and 0 retrying jobs");
		expect(report.html).toContain("Queue sync-work-listing has 2 failed and 1 retrying jobs");
		expect(report.html).toContain("Queue redact-records has 4 failed and 0 retrying jobs");
		expect(report.html).toContain(`in the last ${QUEUE_FAILURE_WINDOW_HOURS} hours`);
	});

	it("renders both sections with pool detail and queue counts when several things alert", () => {
		const report = renderOperationsReport(
			snapshotOf({
				connections: LOW_CENSUS,
				queues: [
					{ queue: "sync-work-listing", failed: 0, retry: 6 },
					{ queue: "settle-cycle", failed: 1, retry: 0 },
				],
			}),
		);
		expect(report.subject).toBe(
			"Anthers operations — 2026-12-21: connections near limit (20 of 22 in use); queues: settle-cycle (1 failed), sync-work-listing (6 retrying)",
		);
		expect(report.html).toContain("<strong>20</strong> in use of 22 usable");
		expect(report.html).toContain("25 max − 3 reserved");
		expect(report.html).toContain("postgres-js (app queries)");
		expect(report.html).toContain("settle-cycle");
		expect(report.html).toContain("sync-work-listing");
	});

	it("keeps sub-threshold retry rows visible in the table without putting them in the subject", () => {
		const report = renderOperationsReport(
			snapshotOf({
				connections: LOW_CENSUS,
				queues: [{ queue: "publish-scheduled", failed: 0, retry: 1 }],
			}),
		);
		expect(report.subject).not.toContain("publish-scheduled");
		expect(report.html).toContain("publish-scheduled");
	});

	it("links to the admin Infrastructure page when ADMIN_URL is set and stays plain text without it", () => {
		const previous = process.env.ADMIN_URL;
		try {
			process.env.ADMIN_URL = "https://admin.anthers.org/";
			const linked = renderOperationsReport(snapshotOf({ connections: LOW_CENSUS }));
			expect(linked.html).toContain('href="https://admin.anthers.org/infrastructure"');

			delete process.env.ADMIN_URL;
			const unlinked = renderOperationsReport(snapshotOf({ connections: LOW_CENSUS }));
			expect(unlinked.html).not.toContain('href="');
			expect(unlinked.html).toContain("Open Infrastructure in the admin app");
		} finally {
			if (previous === undefined) delete process.env.ADMIN_URL;
			else process.env.ADMIN_URL = previous;
		}
	});

	it("escapes untrusted error messages and queue names", async () => {
		const snapshot = await captureOperationsSnapshot(NOW, {
			census: throwingRead("failed <script>alert('x')</script>"),
			queues: async () => [{ queue: "<img src=x>", failed: 1, retry: 0 }],
		});
		const report = renderOperationsReport(snapshot);
		expect(report.html).toContain("failed &lt;script&gt;");
		expect(report.html).not.toContain("<script>");
		expect(report.html).toContain("&lt;img src=x&gt;");
		expect(report.html).not.toContain("<img");
	});

	it("renders a healthy snapshot as within thresholds", () => {
		const report = renderOperationsReport(snapshotOf());
		expect(report.subject).toBe("Anthers operations — 2026-12-21: within alarm thresholds");
		expect(report.html).toContain("No queue has failed or retrying jobs in this window.");
	});
});

describe("runOperationsReport", () => {
	it("sends nothing and never calls the sender on a healthy day", async () => {
		const calls: Array<{ subject: string; html: string }> = [];
		const result = await runOperationsReport(
			NOW,
			async (args) => {
				calls.push(args);
				return { sent: true };
			},
			{ census: async () => HEALTHY_CENSUS, queues: async () => [] },
		);
		expect(calls).toHaveLength(0);
		expect(result.alerted).toBeFalse();
		expect(result.sent).toBeFalse();
	});

	it("sends nothing when queues hold only sub-threshold retries or ordinary retained activity", async () => {
		const calls: Array<{ subject: string; html: string }> = [];
		const result = await runOperationsReport(
			NOW,
			async (args) => {
				calls.push(args);
				return { sent: true };
			},
			{
				census: async () => HEALTHY_CENSUS,
				queues: async () => [{ queue: "sync-work-listing", failed: 0, retry: 3 }],
			},
		);
		expect(calls).toHaveLength(0);
		expect(result.alerted).toBeFalse();
		expect(result.sent).toBeFalse();
	});

	it("sends the rendered report once through the operational channel when thresholds cross", async () => {
		const calls: Array<{ subject: string; html: string }> = [];
		const result = await runOperationsReport(
			NOW,
			async (args) => {
				calls.push(args);
				return { sent: true };
			},
			{ census: async () => HEALTHY_CENSUS, queues: async () => ONE_FAILED_QUEUE },
		);
		expect(calls).toHaveLength(1);
		expect(calls[0]).toEqual({ subject: result.subject, html: result.html });
		expect(result.alerted).toBeTrue();
		expect(result.sent).toBeTrue();
		expect(result.subject).toContain("queues: settle-cycle (1 failed)");
	});

	it("sends when usable connections fall below the alarm margin even with no queue failures", async () => {
		const calls: Array<{ subject: string; html: string }> = [];
		const result = await runOperationsReport(
			NOW,
			async (args) => {
				calls.push(args);
				return { sent: true };
			},
			{ census: async () => LOW_CENSUS, queues: async () => [] },
		);
		expect(calls).toHaveLength(1);
		expect(result.alerted).toBeTrue();
		expect(result.sent).toBeTrue();
		expect(result.subject).toContain("connections near limit (20 of 22 in use)");
	});

	it("sends when a read fails even if every other reading is healthy", async () => {
		const calls: Array<{ subject: string; html: string }> = [];
		const result = await runOperationsReport(
			NOW,
			async (args) => {
				calls.push(args);
				return { sent: true };
			},
			{ census: throwingRead("cluster refused the read"), queues: async () => [] },
		);
		expect(calls).toHaveLength(1);
		expect(result.alerted).toBeTrue();
		expect(result.sent).toBeTrue();
		expect(result.subject).toContain("connections unreadable");
	});

	it("reports a refused send on an alert run without throwing", async () => {
		const result = await runOperationsReport(NOW, async () => ({ sent: false }), {
			census: async () => HEALTHY_CENSUS,
			queues: async () => ONE_FAILED_QUEUE,
		});
		expect(result.alerted).toBeTrue();
		expect(result.sent).toBeFalse();
	});

	it("schedules a daily run after the top-of-hour cron cohort", () => {
		expect(QUEUES.OPERATIONS_REPORT).toBe("operations-report");
		const entry = CRON_SCHEDULES.find(([queue]) => queue === QUEUES.OPERATIONS_REPORT);
		expect(entry?.[1]).toBe("10 6 * * *");
	});
});
