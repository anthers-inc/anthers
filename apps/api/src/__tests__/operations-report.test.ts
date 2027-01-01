// SPDX-License-Identifier: Apache-2.0
/**
 * The daily operations report: the calm-day reading beside the threshold alarms.
 *
 * The suite injects both reads and the sender, so it exercises the report's shape and its
 * fail-soft behavior without manufacturing connection pressure or mailing anyone.
 */
import { describe, expect, it } from "bun:test";
import type { ConnectionCensus } from "../jobs/connection-census.js";
import { CRON_SCHEDULES, QUEUES } from "../jobs/queue.js";
import type { QueueDepth } from "../services/health.js";
import {
	captureOperationsSnapshot,
	renderOperationsReport,
	runOperationsReport,
} from "../services/operations-report.js";

const NOW = new Date("2026-12-21T06:00:00.000Z");

const CENSUS: ConnectionCensus = {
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

const QUEUE_DEPTHS: QueueDepth[] = [
	{ name: "transcode-video", waiting: 2, retry: 1, active: 1, failed: 0 },
	{ name: "settle-cycle", waiting: 0, retry: 0, active: 0, failed: 1 },
];

describe("captureOperationsSnapshot", () => {
	it("keeps both readings when both succeed", async () => {
		const snapshot = await captureOperationsSnapshot(NOW, {
			census: async () => CENSUS,
			queues: async () => QUEUE_DEPTHS,
		});
		expect(snapshot.at).toBe(NOW);
		expect(snapshot.connections).toEqual(CENSUS);
		expect(snapshot.queues).toEqual(QUEUE_DEPTHS);
		expect(snapshot.connectionsError).toBeNull();
		expect(snapshot.queuesError).toBeNull();
	});

	it("reports the side that failed without dropping the side that answered", async () => {
		const snapshot = await captureOperationsSnapshot(NOW, {
			census: async () => {
				throw new Error("cluster refused the read");
			},
			queues: async () => QUEUE_DEPTHS,
		});
		expect(snapshot.connections).toBeNull();
		expect(snapshot.connectionsError).toBe("cluster refused the read");
		expect(snapshot.queues).toEqual(QUEUE_DEPTHS);

		const queuesDown = await captureOperationsSnapshot(NOW, {
			census: async () => CENSUS,
			queues: async () => {
				throw new Error("pgboss.job is missing");
			},
		});
		expect(queuesDown.connections).toEqual(CENSUS);
		expect(queuesDown.queues).toBeNull();
		expect(queuesDown.queuesError).toBe("pgboss.job is missing");
	});
});

describe("renderOperationsReport", () => {
	it("names the connection reading and every non-idle queue", async () => {
		const snapshot = await captureOperationsSnapshot(NOW, {
			census: async () => CENSUS,
			queues: async () => QUEUE_DEPTHS,
		});
		const report = renderOperationsReport(snapshot);
		expect(report.subject).toBe(
			"Anthers operations — 2026-12-21: 9/22 connections, 2 queues with work",
		);
		expect(report.html).toContain("<strong>9</strong> in use of 22 usable");
		expect(report.html).toContain("25 max − 3 reserved");
		expect(report.html).toContain("postgres-js (app queries)");
		expect(report.html).toContain("transcode-video");
		expect(report.html).toContain("settle-cycle");
	});

	it("says when no queue holds work", async () => {
		const snapshot = await captureOperationsSnapshot(NOW, {
			census: async () => CENSUS,
			queues: async () => [],
		});
		const report = renderOperationsReport(snapshot);
		expect(report.subject).toBe(
			"Anthers operations — 2026-12-21: 9/22 connections, 0 queues with work",
		);
		expect(report.html).toContain("No queue holds work right now.");
	});

	it("names unreadable readings and escapes their messages", async () => {
		const snapshot = await captureOperationsSnapshot(NOW, {
			census: async () => {
				throw new Error("failed <script>");
			},
			queues: async () => {
				throw new Error("queue down");
			},
		});
		const report = renderOperationsReport(snapshot);
		expect(report.subject).toContain("connections unreadable");
		expect(report.subject).toContain("queue unreadable");
		expect(report.html).toContain("failed &lt;script&gt;");
		expect(report.html).not.toContain("failed <script>");
		expect(report.html).toContain("Queue depths could not be read — queue down.");
	});
});

describe("runOperationsReport", () => {
	it("sends the rendered report through the operational channel", async () => {
		const calls: Array<{ subject: string; html: string }> = [];
		const result = await runOperationsReport(
			NOW,
			async (args) => {
				calls.push(args);
				return { sent: true };
			},
			{ census: async () => CENSUS, queues: async () => QUEUE_DEPTHS },
		);
		expect(calls).toHaveLength(1);
		expect(calls[0]).toEqual({ subject: result.subject, html: result.html });
		expect(result.sent).toBeTrue();
		expect(result.subject).toContain("9/22 connections");
	});

	it("reports a refused send without throwing", async () => {
		const result = await runOperationsReport(NOW, async () => ({ sent: false }), {
			census: async () => CENSUS,
			queues: async () => QUEUE_DEPTHS,
		});
		expect(result.sent).toBeFalse();
	});

	it("schedules a daily run in the worker cron table", () => {
		expect(QUEUES.OPERATIONS_REPORT).toBe("operations-report");
		const entry = CRON_SCHEDULES.find(([queue]) => queue === QUEUES.OPERATIONS_REPORT);
		expect(entry?.[1]).toBe("0 6 * * *");
	});
});
