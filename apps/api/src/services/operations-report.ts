// SPDX-License-Identifier: Apache-2.0
/**
 * The daily operations report: connection census and queue depth in one recurring reading.
 *
 * The connection census and the queue failure watch are threshold alarms — they speak only
 * when something is already wrong. This report is the calm-day baseline an operator reads to
 * see whether either reading is trending toward its alarm: how many database slots are in
 * use, which pools hold them, and which queues currently hold work. It runs once a day from
 * the worker cron and mails `OPS_ALERT_EMAIL` through the same operational channel the
 * alarms use; it never changes state and never re-runs a job.
 *
 * Both reads are independent and fail soft: a report that cannot read the cluster still
 * reports queue depth, and names the read that failed rather than sending nothing.
 */
import type { ConnectionCensus } from "../jobs/connection-census.js";
import { readCensus } from "../jobs/connection-census.js";
import { sendOperationalAlert } from "./email.js";
import { type QueueDepth, readQueueDepths } from "./health.js";

export type OperationsReportSender = (args: { subject: string; html: string }) => Promise<{
	sent: boolean;
}>;

export interface OperationsSnapshot {
	at: Date;
	connections: ConnectionCensus | null;
	connectionsError: string | null;
	queues: QueueDepth[] | null;
	queuesError: string | null;
}

export interface OperationsReportReads {
	census?: () => Promise<ConnectionCensus>;
	queues?: () => Promise<QueueDepth[]>;
}

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** Read both operational facts independently, keeping whichever side answered. */
export async function captureOperationsSnapshot(
	now: Date = new Date(),
	reads: OperationsReportReads = {},
): Promise<OperationsSnapshot> {
	const [connections, queues] = await Promise.allSettled([
		(reads.census ?? readCensus)(),
		(reads.queues ?? readQueueDepths)(),
	]);
	return {
		at: now,
		connections: connections.status === "fulfilled" ? connections.value : null,
		connectionsError: connections.status === "rejected" ? messageOf(connections.reason) : null,
		queues: queues.status === "fulfilled" ? queues.value : null,
		queuesError: queues.status === "rejected" ? messageOf(queues.reason) : null,
	};
}

function escapeHtml(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
}

function connectionsSection(snapshot: OperationsSnapshot): string {
	if (!snapshot.connections) {
		return `<p style="margin:0 0 16px;">Connections could not be read — ${escapeHtml(snapshot.connectionsError ?? "unknown error")}.</p>`;
	}
	const c = snapshot.connections;
	const pools = Object.entries(c.byPool)
		.sort(([a], [b]) => a.localeCompare(b))
		.map(
			([name, count]) =>
				`<tr><td style="padding:2px 12px 2px 0;">${count}</td><td style="padding:2px 0;">${escapeHtml(name)}</td></tr>`,
		)
		.join("");
	return (
		`<h2 style="font-size:16px;margin:0 0 8px;">Connections</h2>` +
		`<p style="margin:0 0 10px;"><strong>${c.used}</strong> in use of ${c.usable} usable ` +
		`(${c.maxConnections} max − ${c.reserved} reserved), ${c.free} free.</p>` +
		`<table style="border-collapse:collapse;font-size:14px;margin:0 0 18px;">` +
		pools +
		`</table>`
	);
}

function queuesSection(snapshot: OperationsSnapshot): string {
	if (!snapshot.queues) {
		return `<p style="margin:0;">Queue depths could not be read — ${escapeHtml(snapshot.queuesError ?? "unknown error")}.</p>`;
	}
	const header = `<h2 style="font-size:16px;margin:0 0 8px;">Queue depth</h2>`;
	if (snapshot.queues.length === 0) {
		return `${header}<p style="margin:0;">No queue holds work right now.</p>`;
	}
	const rows = snapshot.queues
		.map(
			(queue) =>
				`<tr><td style="padding:2px 12px 2px 0;">${escapeHtml(queue.name)}</td>` +
				`<td style="padding:2px 8px 2px 0;">${queue.waiting}</td>` +
				`<td style="padding:2px 8px 2px 0;">${queue.retry}</td>` +
				`<td style="padding:2px 8px 2px 0;">${queue.active}</td>` +
				`<td style="padding:2px 0;">${queue.failed}</td></tr>`,
		)
		.join("");
	return (
		header +
		`<table style="border-collapse:collapse;font-size:14px;">` +
		`<tr><th style="text-align:left;padding:2px 12px 2px 0;">Queue</th>` +
		`<th style="text-align:left;padding:2px 8px 2px 0;">Waiting</th>` +
		`<th style="text-align:left;padding:2px 8px 2px 0;">Retry</th>` +
		`<th style="text-align:left;padding:2px 8px 2px 0;">Active</th>` +
		`<th style="text-align:left;padding:2px 0;">Failed</th></tr>` +
		rows +
		`</table>`
	);
}

/** Compose the report subject and HTML from one snapshot. Pure, for the suite. */
export function renderOperationsReport(snapshot: OperationsSnapshot): {
	subject: string;
	html: string;
} {
	const day = snapshot.at.toISOString().slice(0, 10);
	const connectionPart = snapshot.connections
		? `${snapshot.connections.used}/${snapshot.connections.usable} connections`
		: "connections unreadable";
	const queuePart = snapshot.queues
		? `${snapshot.queues.length} ${snapshot.queues.length === 1 ? "queue" : "queues"} with work`
		: "queue unreadable";
	const subject = `Anthers operations — ${day}: ${connectionPart}, ${queuePart}`;
	const html =
		`<div style="font-family:system-ui,sans-serif;font-size:14px;line-height:1.5;">` +
		`<p style="margin:0 0 18px;">Daily reading at ${snapshot.at.toISOString()} — connection census and queue depth.</p>` +
		connectionsSection(snapshot) +
		queuesSection(snapshot) +
		`</div>`;
	return { subject, html };
}

/** Capture, render, and send one daily operations report. */
export async function runOperationsReport(
	now: Date = new Date(),
	send: OperationsReportSender = sendOperationalAlert,
	reads: OperationsReportReads = {},
): Promise<{ snapshot: OperationsSnapshot; subject: string; html: string; sent: boolean }> {
	const snapshot = await captureOperationsSnapshot(now, reads);
	const { subject, html } = renderOperationsReport(snapshot);
	const result = await send({ subject, html });
	return { snapshot, subject, html, sent: result.sent };
}
