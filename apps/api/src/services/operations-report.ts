// SPDX-License-Identifier: Apache-2.0
/**
 * The daily operations report: an exception email that stays silent on healthy days.
 *
 * Active operator mail follows one rule: no news is good news. The passive surfaces
 * (the Admin console's Infrastructure page, `/health`, and the public status page) show
 * current state whenever an operator looks; an email interrupts somebody, so this daily
 * cron sends mail only when a reading crosses an alarm threshold or cannot be read.
 *
 * The thresholds are borrowed rather than restated, so this report never disagrees with
 * the dedicated watches that already page in real time:
 * - Connections use `censusVerdict` (fewer than `FREE_SLOT_MARGIN` usable slots free),
 *   the same verdict the fifteen-minute connection census applies.
 * - Queues use `readQueueFailures` and `alarmingQueues` (at least one failed job or a
 *   retry burst of `RETRY_ALERT_THRESHOLD` in a queue, over the 24-hour window the health
 *   check uses). Counts stay per queue and are never summed across queues into one figure:
 *   a combined total hides which queue is failing. Windowing matters twice over here: it
 *   keeps old retained `failed` rows from looking like fresh failures, and it keeps the
 *   cron cohort running alongside this report from being mistaken for a backlog.
 *
 * Both reads are independent and fail soft: a side that cannot be read is itself a reason
 * to send, with the error named beside whatever the other side answered.
 */
import {
	type ConnectionCensus,
	censusVerdict,
	FREE_SLOT_MARGIN,
	readCensus,
} from "../jobs/connection-census.js";
import {
	alarmingQueues,
	FAILED_ALERT_THRESHOLD,
	QUEUE_FAILURE_WINDOW_HOURS,
	type QueueFailureSummary,
	RETRY_ALERT_THRESHOLD,
	readQueueFailures,
} from "../jobs/queue-health.js";
import { EMAIL_LINK_COLOR, escapeHtml, sendOperationalAlert } from "./email.js";

export type OperationsReportSender = (args: { subject: string; html: string }) => Promise<{
	sent: boolean;
}>;

export interface OperationsSnapshot {
	at: Date;
	connections: ConnectionCensus | null;
	connectionsError: string | null;
	/** Per-queue `failed` and `retry` counts over the last 24 hours, never unwindowed depths. */
	queues: QueueFailureSummary[] | null;
	queuesError: string | null;
}

export interface OperationsReportReads {
	census?: () => Promise<ConnectionCensus>;
	queues?: () => Promise<QueueFailureSummary[]>;
}

export interface OperationsAssessment {
	/** Whether this snapshot owes the operator an email. */
	alert: boolean;
	/** Complete plain-text sentences naming what crossed a threshold or could not be read. */
	findings: string[];
	/** Short subject-line phrases naming what fired, without summing counts across queues. */
	subjectParts: string[];
	/** Queues past the failure or retry threshold, sorted by queue name. */
	alarmingQueues: QueueFailureSummary[];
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
		(reads.queues ?? readQueueFailures)(),
	]);
	return {
		at: now,
		connections: connections.status === "fulfilled" ? connections.value : null,
		connectionsError: connections.status === "rejected" ? messageOf(connections.reason) : null,
		queues: queues.status === "fulfilled" ? queues.value : null,
		queuesError: queues.status === "rejected" ? messageOf(queues.reason) : null,
	};
}

function describeQueueCounts(queue: QueueFailureSummary): string {
	const parts: string[] = [];
	if (queue.failed > 0) parts.push(`${queue.failed} failed`);
	if (queue.retry > 0) parts.push(`${queue.retry} retrying`);
	return parts.join(", ");
}

/** Decide purely whether a snapshot is worth an email, and what the email should say first. */
export function evaluateOperations(snapshot: OperationsSnapshot): OperationsAssessment {
	const findings: string[] = [];
	const subjectParts: string[] = [];
	let connectionsAlert = false;
	let alarming: QueueFailureSummary[] = [];

	if (!snapshot.connections) {
		connectionsAlert = true;
		subjectParts.push("connections unreadable");
		findings.push(
			`The connection census could not be read: ${snapshot.connectionsError ?? "unknown error"}.`,
		);
	} else {
		const verdict = censusVerdict(snapshot.connections);
		if (verdict.alert) {
			connectionsAlert = true;
			const c = snapshot.connections;
			subjectParts.push(`connections near limit (${c.used} of ${c.usable} in use)`);
			findings.push(
				`Database connections are near exhaustion: ${c.used} of ${c.usable} usable slots are in use and ${verdict.free} are free, below the threshold of ${FREE_SLOT_MARGIN} free slots.`,
			);
		}
	}

	if (!snapshot.queues) {
		subjectParts.push("queues unreadable");
		findings.push(
			`The queue failure counts could not be read: ${snapshot.queuesError ?? "unknown error"}.`,
		);
	} else {
		alarming = alarmingQueues(snapshot.queues).sort((a, b) => a.queue.localeCompare(b.queue));
		if (alarming.length > 0) {
			const named = alarming
				.slice(0, 2)
				.map((q) => `${q.queue} (${describeQueueCounts(q)})`)
				.join(", ");
			const tail = alarming.length > 2 ? `, and ${alarming.length - 2} more` : "";
			subjectParts.push(`queues: ${named}${tail}`);
		}
		for (const queue of alarming) {
			findings.push(
				`Queue ${queue.queue} has ${queue.failed} failed and ${queue.retry} retrying jobs in the last ${QUEUE_FAILURE_WINDOW_HOURS} hours.`,
			);
		}
	}

	return {
		alert: connectionsAlert || snapshot.queues === null || alarming.length > 0,
		findings,
		subjectParts,
		alarmingQueues: alarming,
	};
}

function connectionsSection(snapshot: OperationsSnapshot): string {
	if (!snapshot.connections) {
		return `<p style="margin:0 0 16px;">Connections could not be read: ${escapeHtml(snapshot.connectionsError ?? "unknown error")}.</p>`;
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
		`<tr><th style="text-align:left;padding:2px 12px 2px 0;">Connections</th>` +
		`<th style="text-align:left;padding:2px 0;">Pool</th></tr>` +
		pools +
		`</table>`
	);
}

function queuesSection(snapshot: OperationsSnapshot): string {
	const header = `<h2 style="font-size:16px;margin:0 0 8px;">Job Queues</h2>`;
	if (!snapshot.queues) {
		return `${header}<p style="margin:0 0 16px;">Queue failure counts could not be read: ${escapeHtml(snapshot.queuesError ?? "unknown error")}.</p>`;
	}
	const rows = snapshot.queues
		.filter((queue) => queue.failed > 0 || queue.retry > 0)
		.slice()
		.sort((a, b) => a.queue.localeCompare(b.queue))
		.map(
			(queue) =>
				`<tr><td style="padding:2px 12px 2px 0;">${escapeHtml(queue.queue)}</td>` +
				`<td style="padding:2px 12px 2px 0;">${queue.failed}</td>` +
				`<td style="padding:2px 0;">${queue.retry}</td></tr>`,
		)
		.join("");
	return (
		header +
		`<p style="margin:0 0 10px;">Counts cover failed and retrying jobs started in the last ${QUEUE_FAILURE_WINDOW_HOURS} hours, the same window the queue failure watch and the health check read. A queue crosses its alert threshold at ${FAILED_ALERT_THRESHOLD} failed job or ${RETRY_ALERT_THRESHOLD} retrying jobs in one queue.</p>` +
		(rows
			? `<table style="border-collapse:collapse;font-size:14px;margin:0 0 18px;">` +
				`<tr><th style="text-align:left;padding:2px 12px 2px 0;">Queue</th>` +
				`<th style="text-align:left;padding:2px 12px 2px 0;">Failed</th>` +
				`<th style="text-align:left;padding:2px 0;">Retrying</th></tr>` +
				rows +
				`</table>`
			: `<p style="margin:0 0 18px;">No queue has failed or retrying jobs in this window.</p>`)
	);
}

function actionSection(): string {
	const adminUrl = process.env.ADMIN_URL?.trim().replace(/\/+$/, "");
	const link = adminUrl
		? `<a href="${escapeHtml(`${adminUrl}/infrastructure`)}" style="color:${EMAIL_LINK_COLOR};">Open Infrastructure in the admin app</a>`
		: "Open Infrastructure in the admin app";
	return (
		`<p style="margin:0 0 14px;">A failed job has exhausted its retries, so that run did not happen. Neither this report nor the admin app re-runs jobs automatically, because some queues move money. Read the error message first, and check whether the job's own sweep or reconciliation path already re-covers the work before re-enqueueing anything by hand.</p>` +
		`<p style="margin:0 0 18px;">${link} to read recent failure messages under Job Queues, failed and stuck transcodes under Media Processing, and issue history under Error Issues.</p>`
	);
}

/**
 * Compose the report subject and HTML from one snapshot. Pure, for the suite. Healthy
 * snapshots render too, though `runOperationsReport` never sends them.
 */
export function renderOperationsReport(snapshot: OperationsSnapshot): {
	subject: string;
	html: string;
} {
	const day = snapshot.at.toISOString().slice(0, 10);
	const assessment = evaluateOperations(snapshot);
	const summary = assessment.subjectParts.length
		? assessment.subjectParts.join("; ")
		: "within alarm thresholds";
	const subject = `Anthers operations — ${day}: ${summary}`;
	const html =
		`<div style="font-family:system-ui,sans-serif;font-size:14px;line-height:1.5;">` +
		`<p style="margin:0 0 14px;">The daily operations check at ${escapeHtml(snapshot.at.toISOString())} is sending mail because a reading crossed an alarm threshold or could not be read. Days when every reading is healthy and readable send nothing.</p>` +
		(assessment.findings.length
			? `<ul style="margin:0 0 18px;padding-left:20px;">${assessment.findings
					.map((finding) => `<li style="margin:0 0 6px;">${escapeHtml(finding)}</li>`)
					.join("")}</ul>`
			: "") +
		connectionsSection(snapshot) +
		queuesSection(snapshot) +
		actionSection() +
		`<p style="margin:22px 0 0;color:#6b6878;font-size:12px;">Current connections, queue depths, and media processing stay visible on the Infrastructure dashboard without triggering mail.</p>` +
		`</div>`;
	return { subject, html };
}

/** Capture and render one daily check, mailing the operator only when it warrants attention. */
export async function runOperationsReport(
	now: Date = new Date(),
	send: OperationsReportSender = sendOperationalAlert,
	reads: OperationsReportReads = {},
): Promise<{
	snapshot: OperationsSnapshot;
	alerted: boolean;
	subject: string;
	html: string;
	sent: boolean;
}> {
	const snapshot = await captureOperationsSnapshot(now, reads);
	const assessment = evaluateOperations(snapshot);
	const { subject, html } = renderOperationsReport(snapshot);
	if (!assessment.alert) {
		return { snapshot, alerted: false, subject, html, sent: false };
	}
	const result = await send({ subject, html });
	return { snapshot, alerted: true, subject, html, sent: result.sent };
}
