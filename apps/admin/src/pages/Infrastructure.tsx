// SPDX-License-Identifier: Apache-2.0
/**
 * Infrastructure: current job and queue health, media processing, the resource view, system
 * health, error issues, the status record, and links out to the dashboards where live logs and
 * spend actually live.
 *
 * The links are deliberate rather than a stopgap. DigitalOcean and Cloudflare already show logs,
 * metrics and billing, and an in-app copy of them would be a second picture of the same thing that
 * could only drift. Monitoring built here later is for what those dashboards cannot show.
 *
 * ⭐ **The page opens with a verdict, not a tally.** Completion counts describe what already
 * happened; an operator arriving here needs to know whether anything is wrong now, and only
 * then the detail behind that answer. Every section still shows its own record, and a section
 * that fails to load says so in place rather than taking the verdict or its neighbours with it.
 *
 * The Resources section is exactly the kind of monitoring the dashboards cannot do, which is why
 * it renders beside the links rather than replacing them: what DO's own graphs cannot show is
 * (a) whether a reading crosses THIS deployment's thresholds — the "soon vs now" answer — and
 * (b) the trend across snapshots, which is the operator's actual upgrade signal. Raw current
 * metrics stay in DO's dashboards; this section is the judgment layer over them.
 *
 * **The operator side of the status page lives here too** — the health probes' timings, the
 * memory reading and queue depths `/health` holds, the error tracker's issues, and the status
 * sampler's record with the outside check's heartbeat. The public page carries only states and
 * sentences; the numbers belong behind the admin gate.
 *
 * The page's Refresh control reloads every read — jobs, preservation, resources, health, error
 * issues and the status record — so a button labeled Refresh cannot leave part of the page
 * showing an older instant.
 */

import {
	bandFor,
	type ResourceComponent,
	type ResourceSignal,
} from "@anthers/shared/resource-thresholds";
import {
	ArrowTopRightOnSquareIcon,
	ChevronDownIcon,
	ChevronUpIcon,
} from "@heroicons/react/24/outline";
import { useCallback, useState } from "react";
import { ErrorAlert, Loading, PageHeader, SectionHeading } from "../components/ui";
import { useAdminData } from "../lib/load";

interface QueueRow {
	name: string;
	created: number;
	retry: number;
	active: number;
	completed: number;
	cancelled: number; // lint-spelling: ignore — keys come from pg-boss's own state values
	failed: number;
}

interface Jobs {
	pgboss: {
		available: boolean;
		queues: QueueRow[];
		failures: { queue: string; state: string; createdOn: string; error: string }[];
	};
	transcodes: {
		counts: Record<string, number>;
		problems: {
			id: number;
			mediaType: string;
			status: string;
			stuck: boolean;
			error: string;
			updatedAt: string;
		}[];
	};
}

interface Band {
	signal: ResourceSignal;
	unit: string;
	soonAt: number;
	nowAt: number;
	remedy: "bigger" | "more" | "off";
	precondition: string | null;
}

interface ComponentView {
	component: ResourceComponent;
	kind: string;
	note: string;
	bands: Band[];
	instanceSize: string | null;
	instanceCount: number | null;
	snapshottedAt: string | null;
	latest: {
		cpuPct: number | null;
		memoryPct: number | null;
		restartCount: number | null;
		notes: string;
	} | null;
	trend: Array<{
		takenAt: string;
		cpuPct: number | null;
		memoryPct: number | null;
		restartCount: number | null;
	}>;
}

interface Resources {
	hasSnapshots: boolean;
	howToSnapshot: string;
	components: ComponentView[];
	spendNote: string;
}

type ComponentState = "operational" | "degraded" | "down";

interface HealthProbe {
	state: ComponentState;
	detail?: string;
	since?: string;
	ms?: number;
}

interface QueueDepth {
	name: string;
	waiting: number;
	retry: number;
	active: number;
	failed: number;
}

interface SystemHealth {
	state: ComponentState;
	components: Record<string, HealthProbe>;
	queueDepths?: QueueDepth[];
	memory: {
		rssBytes: number;
		limitBytes: number | null;
		ratio: number | null;
		sampledAt: string;
	};
	checkedAt: string;
	/** The alarm line `services/memory.ts` uses, carried with the read rather than copied here. */
	memoryAlertRatio: number;
}

interface ErrorIssue {
	id: number;
	source: string;
	message: string;
	count: number;
	firstSeenAt: string;
	lastSeenAt: string;
	release: string;
	route: string | null;
}

interface ErrorIssues {
	issues: ErrorIssue[];
	summary: { total: number; seenLast24h: number; bySource: Record<string, number> };
	limit: number;
}

interface StatusHeartbeat {
	state: "operational" | "degraded" | "down" | "unknown";
	lastReportAt: string | null;
	detail?: string;
}

interface StatusHistoryComponent {
	component: string;
	name: string;
	uptimePct: number | null;
	days: { day: string; state: ComponentState | null }[];
}

interface StatusIncident {
	id: number;
	component: string;
	name: string;
	severity: "degraded" | "down";
	openedAt: string;
	resolvedAt: string | null;
	updates: { at: string; severity: ComponentState; note: string }[];
}

interface StatusRecord {
	heartbeat: StatusHeartbeat;
	history: {
		windowDays: number;
		since: string | null;
		components: StatusHistoryComponent[];
		incidents: StatusIncident[];
		generatedAt: string;
	};
}

/** The state word beside a health badge — the color is never the only signal. */
const COMPONENT_STATE_LABEL: Record<ComponentState, string> = {
	operational: "Operational",
	degraded: "Degraded",
	down: "Down",
};

const COMPONENT_STATE_BADGE: Record<ComponentState, string> = {
	operational: "badge badge-sm badge-success",
	degraded: "badge badge-sm badge-warning",
	down: "badge badge-sm badge-error",
};

/** The two probes `/health` answers, named for an operator rather than by their JSON keys. */
const PROBE_LABELS: Record<string, string> = {
	database: "Database",
	jobQueue: "Job Queue",
};

const HEARTBEAT_LABEL: Record<StatusHeartbeat["state"], string> = {
	operational: "Operational",
	degraded: "Degraded",
	down: "Down",
	unknown: "No Fresh Report",
};

const HEARTBEAT_BADGE: Record<StatusHeartbeat["state"], string> = {
	operational: "badge badge-sm badge-success",
	degraded: "badge badge-sm badge-warning",
	down: "badge badge-sm badge-error",
	unknown: "badge badge-sm badge-ghost",
};

const FINDING_DOT_CLASS: Record<"bad" | "warn", string> = {
	bad: "mt-1.5 h-2 w-2 shrink-0 rounded-full bg-error",
	warn: "mt-1.5 h-2 w-2 shrink-0 rounded-full bg-warning",
};

const MEMORY_STATE_VIEW: Record<"none" | "alarm" | "ok", { label: string; badgeClass: string }> = {
	none: { label: "No Ceiling", badgeClass: "badge badge-sm badge-ghost" },
	alarm: { label: "Above Alarm Line", badgeClass: "badge badge-sm badge-warning" },
	ok: { label: "Within Ceiling", badgeClass: "badge badge-sm badge-success" },
};

const DAY_STATE_CLASS: Record<ComponentState | "none", string> = {
	operational: "h-3 min-w-0 flex-1 rounded-[1px] bg-success",
	degraded: "h-3 min-w-0 flex-1 rounded-[1px] bg-warning",
	down: "h-3 min-w-0 flex-1 rounded-[1px] bg-error",
	none: "h-3 min-w-0 flex-1 rounded-[1px] bg-base-content/10",
};

const INCIDENT_SEVERITY_BADGE: Record<"degraded" | "down", string> = {
	degraded: "badge badge-sm badge-warning",
	down: "badge badge-sm badge-error",
};

const MEDIA_STATUS_BADGE: Record<string, string> = {
	failed: "badge badge-error",
	completed: "badge badge-success",
};

const MEDIA_PROBLEM_BADGE: Record<"stuck" | "failed", string> = {
	stuck: "badge badge-sm badge-warning",
	failed: "badge badge-sm badge-error",
};

/** A timestamp an operator reads in their own locale; an unparseable value is left as sent. */
function formatWhen(iso: string): string {
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return iso;
	return date.toLocaleString(undefined, {
		year: "numeric",
		month: "short",
		day: "numeric",
		hour: "numeric",
		minute: "2-digit",
	});
}

/** Bytes as a reading's own unit: GiB for a ceiling, MB for the resident figure. */
function formatBytes(bytes: number): string {
	if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
	if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
	return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** The label each signal reads as on a card, title-case per the interface conventions. */
const SIGNAL_LABELS: Record<ResourceSignal, string> = {
	cpu: "CPU",
	memory: "Memory",
	restarts: "Restarts",
	duration: "Run Duration",
};

/** Which metric column a signal's latest reading comes from. */
const SIGNAL_VALUE: Record<ResourceSignal, (l: ComponentView["latest"]) => number | null> = {
	cpu: (l) => l?.cpuPct ?? null,
	memory: (l) => l?.memoryPct ?? null,
	restarts: (l) => l?.restartCount ?? null,
	duration: () => null, // a batch job's duration is not in the snapshot's metric columns
};

/** The remedy as a sentence, so a rendered cue names the lever rather than a code. */
const REMEDY_SENTENCE: Record<Band["remedy"], string> = {
	bigger: "The remedy is a bigger instance.",
	more: "The remedy is more instances.",
	off: "The remedy is moving this work off the instance.",
};

/** The remedy as the table cell's own label, so every band answers "which lever" at a glance. */
const REMEDY_LABEL: Record<Band["remedy"], string> = {
	bigger: "Bigger Instance",
	more: "More Instances",
	off: "Move off the Instance",
};

/**
 * A reading in its signal's own unit. CPU and memory are percentages and keep one decimal;
 * restarts and other counts are integers, never `2.0`; a duration is minutes.
 */
function formatReading(signal: ResourceSignal, value: number): string {
	if (signal === "cpu" || signal === "memory") return `${value.toFixed(1)}%`;
	if (signal === "duration") return `${Number.isInteger(value) ? value : value.toFixed(1)} min`;
	return String(Math.round(value));
}

/** One threshold in the same unit as its reading. */
function formatThreshold(signal: ResourceSignal, value: number): string {
	if (signal === "cpu" || signal === "memory") return `${value}%`;
	if (signal === "duration") return `${value} min`;
	return String(value);
}

/** "1 job", "2 jobs" — a count read as a phrase rather than a bare figure. */
function countLabel(n: number, one: string, many = `${one}s`): string {
	return `${n} ${n === 1 ? one : many}`;
}

/** "a", "a and b", "a, b, and c" — the list form a sentence needs. */
function joinList(items: string[]): string {
	if (items.length <= 1) return items[0] ?? "";
	if (items.length === 2) return `${items[0]} and ${items[1]}`;
	return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
}

type HealthTone = "bad" | "warn" | "ok" | "unknown";

interface HealthFinding {
	tone: "bad" | "warn";
	text: string;
	href: string;
}

interface HealthReading {
	tone: HealthTone;
	label: string;
	summary: string;
	findings: HealthFinding[];
}

/**
 * The verdict the page opens with, from the three reads that report on it.
 *
 * 🚨 **"No problems detected" is only ever said when every read answered.** A read that failed
 * is a partial reading, because the one section that would have shown the problem is exactly
 * the one that did not answer — and a green badge over a failed request is the shape of a
 * monitoring page nobody can trust. A missing snapshot is likewise stated rather than passed
 * over: thresholds with no readings are guidance, not an all-clear.
 */
function healthReading(input: {
	jobs: Jobs | null;
	jobsError: string | null;
	preservationError: string | null;
	resources: Resources | null;
	resourcesError: string | null;
	health: SystemHealth | null;
	healthError: string | null;
	errorIssues: ErrorIssues | null;
	errorIssuesError: string | null;
	statusRecord: StatusRecord | null;
	statusRecordError: string | null;
	/** True only while the page is still waiting on its first answer from any section. */
	firstLoad: boolean;
}): HealthReading {
	const {
		jobs,
		jobsError,
		preservationError,
		resources,
		resourcesError,
		health,
		healthError,
		errorIssues,
		errorIssuesError,
		statusRecord,
		statusRecordError,
		firstLoad,
	} = input;
	const findings: HealthFinding[] = [];
	const unread: string[] = [];
	if (jobsError) unread.push("the job queues");
	if (preservationError) unread.push("the preservation inventory");
	if (resourcesError) unread.push("the resource readings");
	if (healthError) unread.push("the system health probes");
	if (errorIssuesError) unread.push("the error tracker");
	if (statusRecordError) unread.push("the status record");

	if (jobs) {
		const failed = jobs.pgboss.queues.reduce((n, q) => n + q.failed, 0);
		const retrying = jobs.pgboss.queues.reduce((n, q) => n + q.retry, 0);
		if (!jobs.pgboss.available) {
			findings.push({
				tone: "warn",
				href: "#job-queues",
				text: "The job queue has no schema yet, so there is no queue state to read.",
			});
		}
		if (failed > 0) {
			findings.push({
				tone: "bad",
				href: "#job-queues",
				text: `${countLabel(failed, "failed job")} still in the queues.`,
			});
		}
		if (retrying > 0) {
			findings.push({
				tone: "warn",
				href: "#job-queues",
				text: `${countLabel(retrying, "job")} waiting to retry.`,
			});
		}
		const failedMedia = jobs.transcodes.problems.filter((p) => !p.stuck).length;
		const stuckMedia = jobs.transcodes.problems.filter((p) => p.stuck).length;
		if (failedMedia > 0) {
			findings.push({
				tone: "bad",
				href: "#media-processing",
				text: `${countLabel(failedMedia, "media job")} failed.`,
			});
		}
		if (stuckMedia > 0) {
			findings.push({
				tone: "warn",
				href: "#media-processing",
				text: `${countLabel(stuckMedia, "media job")} has been processing for over 30 minutes.`,
			});
		}
	}

	if (resources) {
		if (!resources.hasSnapshots) {
			findings.push({
				tone: "warn",
				href: "#resources",
				text: "No resource snapshot has been recorded, so the thresholds have no readings.",
			});
		} else {
			const newest = resources.components
				.map((entry) => entry.snapshottedAt)
				.filter((at): at is string => at !== null)
				.sort()
				.at(-1);
			if (newest && Date.now() - new Date(newest).getTime() > 24 * 60 * 60 * 1000) {
				findings.push({
					tone: "warn",
					href: "#resources",
					text: `The newest resource snapshot is from ${new Date(newest).toLocaleString()}, so these readings do not describe the last day.`,
				});
			}
			const missing = resources.components
				.filter((entry) => entry.bands.length > 0 && entry.snapshottedAt === null)
				.map((entry) => entry.component);
			if (missing.length > 0) {
				findings.push({
					tone: "warn",
					href: "#resources",
					text: `No reading yet for ${joinList(missing)}.`,
				});
			}
			for (const entry of resources.components) {
				const now: string[] = [];
				const soon: string[] = [];
				for (const band of entry.bands) {
					const value = SIGNAL_VALUE[band.signal](entry.latest);
					if (value === null) continue;
					const state = bandFor(entry.component, band.signal, value);
					if (state === "now") now.push(SIGNAL_LABELS[band.signal]);
					else if (state === "soon") soon.push(SIGNAL_LABELS[band.signal]);
				}
				if (now.length > 0) {
					findings.push({
						tone: "bad",
						href: "#resources",
						text: `The ${entry.component} component is past its now band on ${joinList(now)}.`,
					});
				} else if (soon.length > 0) {
					findings.push({
						tone: "warn",
						href: "#resources",
						text: `The ${entry.component} component is inside its soon band on ${joinList(soon)}.`,
					});
				}
			}
		}
	}

	if (health) {
		const database = health.components.database;
		if (database && database.state !== "operational") {
			findings.push({
				tone: database.state === "down" ? "bad" : "warn",
				href: "#system-health",
				text: `The database probe reports ${COMPONENT_STATE_LABEL[database.state].toLowerCase()}.`,
			});
		}
		if (health.memory.ratio !== null && health.memory.ratio >= health.memoryAlertRatio) {
			findings.push({
				tone: "warn",
				href: "#system-health",
				text: `API memory is at ${(health.memory.ratio * 100).toFixed(1)}% of its container ceiling.`,
			});
		}
	}

	if (errorIssues && errorIssues.summary.seenLast24h > 0) {
		findings.push({
			tone: "warn",
			href: "#error-issues",
			text: `${countLabel(errorIssues.summary.seenLast24h, "error issue")} seen in the last 24 hours.`,
		});
	}

	if (statusRecord) {
		const heartbeat = statusRecord.heartbeat;
		if (heartbeat.state === "down") {
			findings.push({
				tone: "bad",
				href: "#status-record",
				text: "The outside check reports the site is down.",
			});
		} else if (heartbeat.state === "degraded") {
			findings.push({
				tone: "warn",
				href: "#status-record",
				text: "The outside check reports degraded performance.",
			});
		} else if (heartbeat.state === "unknown") {
			findings.push({
				tone: "warn",
				href: "#status-record",
				text: "The outside check has no fresh report.",
			});
		}
	}

	if (firstLoad) {
		return {
			tone: "unknown",
			label: "Reading Current Health",
			summary:
				"Reading the queues, media jobs, resource snapshots, health probes, errors, and status record.",
			findings: [],
		};
	}

	const bad = findings.filter((finding) => finding.tone === "bad").length;
	if (bad > 0) {
		return {
			tone: "bad",
			label: "Attention Needed",
			summary: bad === 1 ? "One item needs attention now." : `${bad} items need attention now.`,
			findings,
		};
	}
	if (unread.length > 0) {
		if (!jobs && !resources && !health && !errorIssues && !statusRecord) {
			return {
				tone: "unknown",
				label: "Health Unavailable",
				summary: "None of the reads on this page answered. Try Refresh.",
				findings,
			};
		}
		return {
			tone: "warn",
			label: "Partial Reading",
			summary: `Could not read ${joinList(unread)}, so this verdict covers only what answered.`,
			findings,
		};
	}
	if (findings.length > 0) {
		return {
			tone: "warn",
			label: "Worth a Look",
			summary:
				findings.length === 1
					? "One item needs a look before this page can call everything healthy."
					: `${findings.length} items need a look before this page can call everything healthy.`,
			findings,
		};
	}
	return {
		tone: "ok",
		label: "No Problems Detected",
		summary:
			"The queues, media jobs, resources, health probes, errors, and status record this page covers are within their thresholds.",
		findings: [],
	};
}

/** The badge class for a verdict tone. */
const HEALTH_BADGE: Record<HealthTone, string> = {
	bad: "badge badge-error",
	warn: "badge badge-warning",
	ok: "badge badge-success",
	unknown: "badge badge-ghost",
};

/** The verdict card at the top of the page: what is wrong now, and where to read about it. */
function CurrentHealth({
	jobs,
	jobsError,
	preservationError,
	resources,
	resourcesError,
	health,
	healthError,
	errorIssues,
	errorIssuesError,
	statusRecord,
	statusRecordError,
	firstLoad,
	loading,
}: {
	jobs: Jobs | null;
	jobsError: string | null;
	preservationError: string | null;
	resources: Resources | null;
	resourcesError: string | null;
	health: SystemHealth | null;
	healthError: string | null;
	errorIssues: ErrorIssues | null;
	errorIssuesError: string | null;
	statusRecord: StatusRecord | null;
	statusRecordError: string | null;
	firstLoad: boolean;
	loading: boolean;
}) {
	const reading = healthReading({
		jobs,
		jobsError,
		preservationError,
		resources,
		resourcesError,
		health,
		healthError,
		errorIssues,
		errorIssuesError,
		statusRecord,
		statusRecordError,
		firstLoad,
	});

	return (
		<section className="mb-10" aria-labelledby="current-health">
			<div className="rounded-box border border-base-300 bg-base-100 p-4 sm:p-5">
				<div className="flex flex-wrap items-center gap-x-3 gap-y-2">
					<h2 id="current-health" className="text-lg font-semibold">
						Current Health
					</h2>
					<span className={HEALTH_BADGE[reading.tone]}>{reading.label}</span>
					{loading && reading.tone !== "unknown" && (
						<span className="text-xs text-base-content/60" role="status">
							Refreshing…
						</span>
					)}
				</div>
				<p className="mt-2 text-sm text-base-content/70">{reading.summary}</p>
				{reading.findings.length > 0 && (
					<ul className="mt-3 space-y-1 text-sm">
						{reading.findings.map((finding) => (
							<li key={finding.text} className="flex gap-2">
								<span className={FINDING_DOT_CLASS[finding.tone]} aria-hidden="true" />
								<span>
									{finding.text}{" "}
									<a href={finding.href} className="link">
										See the Detail
									</a>
								</span>
							</li>
						))}
					</ul>
				)}
			</div>
		</section>
	);
}

/** A small sparkline of the last few trend points, as inline SVG — no chart library for this. */
function Sparkline({ points }: { points: number[] }) {
	if (points.length < 2) return null;
	const min = Math.min(...points);
	const max = Math.max(...points);
	const span = max - min || 1;
	const width = 120;
	const height = 28;
	const step = width / (points.length - 1);
	const path = points
		.map(
			(p, i) =>
				`${i === 0 ? "M" : "L"}${(i * step).toFixed(1)},${(height - ((p - min) / span) * (height - 4) - 2).toFixed(1)}`,
		)
		.join(" ");
	return (
		<svg viewBox={`0 0 ${width} ${height}`} className="h-7 w-28 text-primary" aria-hidden="true">
			<path d={path} fill="none" stroke="currentColor" strokeWidth="1.5" />
		</svg>
	);
}

/**
 * One component's card: shape, each signal against its bands, the trend, and the remedies.
 *
 * ⭐ **The threshold table renders even with no snapshot.** A card that collapsed to "run the
 * snapshot command" threw away the only part of the section that answers the operator's actual
 * question — which lever would this signal argue for — so every band renders its unit, both
 * thresholds and its remedy, with a No Reading badge where the value is absent.
 */
function ComponentCard({ entry }: { entry: ComponentView }) {
	return (
		<div className="min-w-0 rounded-box border border-base-300 bg-base-100 p-4">
			<div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
				<span className="font-mono text-sm font-semibold">{entry.component}</span>
				<span className="text-xs text-base-content/60">
					{entry.kind === "static"
						? "Static Site"
						: `${entry.instanceSize ?? "unknown size"} · ${entry.instanceCount ?? "—"} instance(s)`}
				</span>
			</div>

			{entry.snapshottedAt ? (
				<p className="mt-1 text-xs text-base-content/60">
					Reading taken {new Date(entry.snapshottedAt).toLocaleString()}.
				</p>
			) : (
				<p className="mt-2 text-sm text-base-content/60">
					No snapshot yet. Run <code className="font-mono text-xs">make resource-snapshot</code> on
					the operator machine; the thresholds below stay as guidance until then.
				</p>
			)}

			{entry.bands.length > 0 ? (
				<div className="-mx-1 mt-2 overflow-x-auto px-1">
					<table className="table table-sm">
						<thead>
							<tr>
								<th>Signal</th>
								<th className="text-right">Latest</th>
								<th className="text-right">Soon / Now</th>
								<th>Remedy</th>
								<th>Reading</th>
							</tr>
						</thead>
						<tbody>
							{entry.bands.map((band) => {
								const value = SIGNAL_VALUE[band.signal](entry.latest);
								const bandState =
									value === null ? null : bandFor(entry.component, band.signal, value);
								return (
									<tr key={band.signal}>
										<td>
											{SIGNAL_LABELS[band.signal]}
											<span className="block text-xs text-base-content/50">{band.unit}</span>
										</td>
										<td className="text-right tabular-nums">
											{value === null ? "—" : formatReading(band.signal, value)}
										</td>
										<td className="whitespace-nowrap text-right tabular-nums text-base-content/60">
											{formatThreshold(band.signal, band.soonAt)} /{" "}
											{formatThreshold(band.signal, band.nowAt)}
										</td>
										<td className="text-xs">{REMEDY_LABEL[band.remedy]}</td>
										<td>
											{value === null ? (
												<span className="badge badge-ghost badge-sm whitespace-nowrap">
													No Reading
												</span>
											) : bandState === "now" ? (
												<span className="badge badge-error badge-sm whitespace-nowrap">
													Upgrade Now
												</span>
											) : bandState === "soon" ? (
												<span className="badge badge-warning badge-sm whitespace-nowrap">
													Upgrade Soon
												</span>
											) : (
												<span className="badge badge-success badge-sm whitespace-nowrap">
													Within Bands
												</span>
											)}
										</td>
									</tr>
								);
							})}
						</tbody>
					</table>
				</div>
			) : (
				<p className="mt-2 text-sm text-base-content/60">
					No compute signals to read for a static site.
				</p>
			)}

			{/* The trend: one sparkline per metric the component carries, newest on the right. */}
			{entry.trend.length >= 2 && (
				<div className="mt-2 flex flex-wrap items-center gap-4 text-xs text-base-content/60">
					{(["cpuPct", "memoryPct", "restartCount"] as const)
						.filter((key) =>
							entry.bands.some(
								(b) =>
									SIGNAL_VALUE[b.signal](entry.latest) !== undefined &&
									key ===
										(b.signal === "cpu"
											? "cpuPct"
											: b.signal === "memory"
												? "memoryPct"
												: "restartCount"),
							),
						)
						.map((key) => {
							const points = entry.trend.map((t) => t[key]).filter((v): v is number => v !== null);
							if (points.length < 2) return null;
							const label = key === "cpuPct" ? "CPU" : key === "memoryPct" ? "Memory" : "Restarts";
							return (
								<div key={key} className="flex items-center gap-1">
									<span>{label}</span>
									<Sparkline points={points} />
								</div>
							);
						})}
				</div>
			)}

			{/* Every live cue renders its remedy beside it, and the remedy's precondition with it. */}
			{entry.bands.map((band) => {
				const value = SIGNAL_VALUE[band.signal](entry.latest);
				const bandState = value === null ? null : bandFor(entry.component, band.signal, value);
				if (bandState === null || value === null) return null;
				return (
					<div key={`${band.signal}-cue`} className="mt-2 rounded bg-base-200/50 p-2 text-xs">
						<strong>{bandState === "now" ? "Upgrade Now" : "Upgrade Soon"}:</strong>{" "}
						{SIGNAL_LABELS[band.signal]} is at {formatReading(band.signal, value)},{" "}
						{bandState === "now" ? "past" : "inside"} its {bandState} band.{" "}
						{REMEDY_SENTENCE[band.remedy]}
						{band.precondition && (
							<>
								{" "}
								<span className="text-warning">{band.precondition}</span>
							</>
						)}
					</div>
				);
			})}

			<p className="mt-2 text-xs text-base-content/50">{entry.note}</p>
			{entry.latest?.notes && (
				<p className="mt-1 text-xs text-base-content/50">Snapshot note: {entry.latest.notes}</p>
			)}
		</div>
	);
}

/**
 * What the preservation program is holding.
 *
 * ⭐ **The program's inventory, not its policy.** Purchase preservation keeps the media of
 * any Work somebody saved, indefinitely and at Anthers' cost, so an operator needs the two
 * figures that grow: how many Works, and how many bytes the vendor bills for them. The cost
 * line applies the storage rate to the byte count rather than quoting a separate number, so
 * a vendor move shows up here without an edit.
 */
interface Preservation {
	works: number;
	bytes: number;
	monthlyCost: number;
}

function PreservationSection({
	data,
	loading,
	error,
}: {
	data: Preservation | null;
	loading: boolean;
	error: string | null;
}) {
	return (
		<section id="preservation" className="scroll-mt-6">
			<SectionHeading>Preservation</SectionHeading>
			{error && <ErrorAlert>{error}</ErrorAlert>}
			{loading && !data ? (
				<Loading />
			) : data ? (
				<div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
					<div className="rounded-box border border-base-300 bg-base-100 p-4">
						<p className="text-xs uppercase tracking-wide text-base-content/50">Works kept</p>
						<p className="mt-1 text-2xl font-semibold tabular-nums">{data.works}</p>
					</div>
					<div className="rounded-box border border-base-300 bg-base-100 p-4">
						<p className="text-xs uppercase tracking-wide text-base-content/50">Bytes held</p>
						<p className="mt-1 text-2xl font-semibold tabular-nums">
							{(data.bytes / 1024 ** 3).toFixed(2)} GiB
						</p>
					</div>
					<div className="rounded-box border border-base-300 bg-base-100 p-4">
						<p className="text-xs uppercase tracking-wide text-base-content/50">At cost, monthly</p>
						<p className="mt-1 text-2xl font-semibold tabular-nums">
							${data.monthlyCost.toFixed(2)}
						</p>
					</div>
				</div>
			) : null}
		</section>
	);
}

function ResourcesSection({
	data,
	loading,
	error,
}: {
	data: Resources | null;
	loading: boolean;
	error: string | null;
}) {
	return (
		<section id="resources" className="scroll-mt-6">
			<SectionHeading>Resources</SectionHeading>
			{error && <ErrorAlert>{error}</ErrorAlert>}
			{loading && !data ? (
				<Loading />
			) : data ? (
				<>
					{!data.hasSnapshots && (
						<div className="alert mb-3">
							<span>
								No snapshot has been recorded yet. Run{" "}
								<code className="font-mono text-xs">{data.howToSnapshot}</code> on the operator
								machine; until then the thresholds below are guidance with no reading behind them.
							</span>
						</div>
					)}
					<div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
						{data.components.map((entry) => (
							<ComponentCard key={entry.component} entry={entry} />
						))}
					</div>
					<p className="mt-3 text-sm text-base-content/60">
						Snapshots come from the operator's own{" "}
						<code className="font-mono text-xs">make resource-snapshot</code> run; the app cannot
						read DigitalOcean's metrics for itself. {data.spendNote}
					</p>
				</>
			) : null}
		</section>
	);
}

// ⚠️ Two vendors, which is why these are not all DigitalOcean links: DigitalOcean runs the app and
// the Postgres, and media storage is Cloudflare R2.
const OPERATOR_LINKS = [
	{
		label: "Apps Dashboard",
		href: "https://cloud.digitalocean.com/apps",
		hint: "Deployments, runtime logs, insights",
	},
	{
		label: "Billing and Usage",
		href: "https://cloud.digitalocean.com/account/billing",
		hint: "Current spend, invoices, history",
	},
	{
		label: "Managed Database",
		href: "https://cloud.digitalocean.com/databases",
		hint: "Postgres metrics, connections, backups",
	},
	{
		label: "R2 Media Storage",
		href: "https://dash.cloudflare.com/?to=/:account/r2/overview",
		hint: "anthers-media-public and anthers-media-private, CORS, lifecycle",
	},
];

/**
 * An error cell that starts as one clipped line and expands to the full, selectable text.
 * Long failure messages are the whole story of a failure row, so the expanded form is ordinary
 * text with the browser's own selection rather than the text of a button; the collapse control
 * is a separate small button below it.
 */
function ExpansibleError({ text }: { text: string }) {
	const [expanded, setExpanded] = useState(false);
	if (!text) return <>—</>;

	return expanded ? (
		<div className="max-w-md">
			<pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words font-mono text-xs text-error select-text">
				{text}
			</pre>
			<button
				type="button"
				className="mt-1 inline-flex items-center gap-1 text-xs text-base-content/60 hover:text-primary"
				onClick={() => setExpanded(false)}
				aria-expanded
			>
				Collapse
				<ChevronUpIcon className="h-3 w-3" />
			</button>
		</div>
	) : (
		<button
			type="button"
			className="block max-w-md truncate font-mono text-xs hover:text-primary"
			onClick={() => setExpanded(true)}
			title={text}
			aria-expanded={false}
		>
			{text}
			<ChevronDownIcon className="ml-1 inline h-3 w-3 align-[-1px] text-base-content/40" />
		</button>
	);
}

/**
 * The queue table. Split from the section so the actionable rows and the idle remainder
 * render through one shape and cannot drift apart.
 */
function QueueTable({ rows }: { rows: QueueRow[] }) {
	return (
		<div className="overflow-x-auto rounded-box border border-base-300 bg-base-100">
			<table className="table table-sm">
				<thead>
					<tr>
						<th>Queue</th>
						<th className="text-right">Active</th>
						<th className="text-right">Waiting</th>
						<th className="text-right">Retry</th>
						<th className="text-right">Failed</th>
					</tr>
				</thead>
				<tbody>
					{rows.map((q) => (
						<tr key={q.name}>
							<td className="font-mono text-xs">{q.name}</td>
							<td className="text-right tabular-nums">{q.active || "—"}</td>
							<td className="text-right tabular-nums">{q.created || "—"}</td>
							<td className="text-right tabular-nums">
								{q.retry ? <span className="text-warning">{q.retry}</span> : "—"}
							</td>
							<td className="text-right tabular-nums">
								{q.failed ? <span className="font-semibold text-error">{q.failed}</span> : "—"}
							</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

/** The `/health` probes: state, how long each took, and anything the probe has to say. */
function ProbesCard({ health }: { health: SystemHealth }) {
	const probes = Object.entries(health.components);
	return (
		<div className="min-w-0 rounded-box border border-base-300 bg-base-100 p-4">
			<div className="text-xs uppercase tracking-wide text-base-content/50">Probes</div>
			{probes.length === 0 ? (
				<p className="mt-2 text-sm text-base-content/60">The health check named no probes.</p>
			) : (
				<ul className="mt-2 space-y-3">
					{probes.map(([key, probe]) => (
						<li key={key} className="flex items-start justify-between gap-3">
							<div className="min-w-0">
								<div className="font-medium">{PROBE_LABELS[key] ?? key}</div>
								{(probe.detail || probe.since) && (
									<p className="mt-0.5 text-xs text-base-content/70">
										{probe.detail}
										{probe.since ? ` Since ${formatWhen(probe.since)}.` : ""}
									</p>
								)}
							</div>
							<div className="shrink-0 text-right">
								<span className={COMPONENT_STATE_BADGE[probe.state]}>
									{COMPONENT_STATE_LABEL[probe.state]}
								</span>
								{probe.ms !== undefined && (
									<div className="mt-1 text-xs text-base-content/60 tabular-nums">
										{probe.ms} ms
									</div>
								)}
							</div>
						</li>
					))}
				</ul>
			)}
		</div>
	);
}

/** The API process's memory reading against the container ceiling — the alarm line travels with it. */
function MemoryCard({ health }: { health: SystemHealth }) {
	const { memory } = health;
	const overAlarm = memory.ratio !== null && memory.ratio >= health.memoryAlertRatio;
	const memoryState = memory.ratio === null ? "none" : overAlarm ? "alarm" : "ok";
	const view = MEMORY_STATE_VIEW[memoryState];
	return (
		<div className="min-w-0 rounded-box border border-base-300 bg-base-100 p-4">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="text-xs uppercase tracking-wide text-base-content/50">API Memory</div>
				<span className={view.badgeClass}>{view.label}</span>
			</div>
			{memory.ratio === null || memory.limitBytes === null ? (
				<p className="mt-2 text-sm text-base-content/70">
					{formatBytes(memory.rssBytes)} resident; this process reports no container memory ceiling.
				</p>
			) : (
				<>
					<p className="mt-2 text-2xl font-semibold tabular-nums">
						{(memory.ratio * 100).toFixed(1)}%
					</p>
					<p className="mt-0.5 text-xs text-base-content/70">
						{formatBytes(memory.rssBytes)} resident of {formatBytes(memory.limitBytes)} ceiling
					</p>
				</>
			)}
			<p className="mt-2 text-xs text-base-content/60">
				Sampled {formatWhen(memory.sampledAt)}; the alarm line is{" "}
				{Math.round(health.memoryAlertRatio * 100)}%.
			</p>
		</div>
	);
}

/** The queue depth sums the health read carries; the per-queue detail is the Job Queues section. */
function QueueDepthCard({ health }: { health: SystemHealth }) {
	const depths = health.queueDepths;
	const totals = (depths ?? []).reduce(
		(sum, depth) => ({
			waiting: sum.waiting + depth.waiting,
			retry: sum.retry + depth.retry,
			active: sum.active + depth.active,
			failed: sum.failed + depth.failed,
		}),
		{ waiting: 0, retry: 0, active: 0, failed: 0 },
	);
	return (
		<div className="min-w-0 rounded-box border border-base-300 bg-base-100 p-4">
			<div className="text-xs uppercase tracking-wide text-base-content/50">Queue Depth</div>
			{depths === undefined ? (
				<p className="mt-2 text-sm text-base-content/70">
					The job queue did not answer, so there is no depth reading.
				</p>
			) : depths.length === 0 ? (
				<p className="mt-2 text-sm text-base-content/70">
					No queue holds waiting, retrying, active, or failed jobs.
				</p>
			) : (
				<>
					<dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2">
						<div>
							<dt className="text-xs text-base-content/60">Waiting</dt>
							<dd className="text-xl font-semibold tabular-nums">{totals.waiting}</dd>
						</div>
						<div>
							<dt className="text-xs text-base-content/60">Retrying</dt>
							<dd className="text-xl font-semibold tabular-nums">{totals.retry}</dd>
						</div>
						<div>
							<dt className="text-xs text-base-content/60">Active</dt>
							<dd className="text-xl font-semibold tabular-nums">{totals.active}</dd>
						</div>
						<div>
							<dt className="text-xs text-base-content/60">Failed</dt>
							<dd className="text-xl font-semibold tabular-nums">{totals.failed}</dd>
						</div>
					</dl>
					<p className="mt-2 text-xs text-base-content/60">
						Across {countLabel(depths.length, "queue")} holding work. Per-queue detail is in Job
						Queues below.
					</p>
				</>
			)}
		</div>
	);
}

function SystemHealthSection({
	data,
	loading,
	error,
}: {
	data: SystemHealth | null;
	loading: boolean;
	error: string | null;
}) {
	return (
		<section id="system-health" className="mt-10 scroll-mt-6">
			<SectionHeading>System Health</SectionHeading>
			{error && (
				<ErrorAlert>
					The health read failed: {error}
					{data ? " The probes below are from the last successful read." : ""}
				</ErrorAlert>
			)}
			{loading && !data ? (
				<Loading />
			) : data ? (
				<>
					<div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
						<ProbesCard health={data} />
						<MemoryCard health={data} />
						<QueueDepthCard health={data} />
					</div>
					<p className="mt-2 text-xs text-base-content/60">
						Checked at {formatWhen(data.checkedAt)}.
					</p>
				</>
			) : null}
		</section>
	);
}

function ErrorIssuesSection({
	data,
	loading,
	error,
}: {
	data: ErrorIssues | null;
	loading: boolean;
	error: string | null;
}) {
	const sourceSummary =
		data && Object.keys(data.summary.bySource).length > 0
			? Object.entries(data.summary.bySource)
					.map(([source, n]) => `${source} ${n}`)
					.join(", ")
			: null;
	return (
		<section id="error-issues" className="mt-10 scroll-mt-6">
			<SectionHeading>Error Issues</SectionHeading>
			{error && (
				<ErrorAlert>
					The error tracker read failed: {error}
					{data ? " The issues below are from the last successful read." : ""}
				</ErrorAlert>
			)}
			{loading && !data ? (
				<Loading />
			) : data ? (
				<>
					<p className="mb-3 text-sm text-base-content/70">
						{data.summary.total === 0
							? "The error tracker holds no issues."
							: `${countLabel(data.summary.total, "issue")} tracked, ${data.summary.seenLast24h} seen in the last 24 hours.`}
						{sourceSummary ? ` By source: ${sourceSummary}.` : ""}
					</p>
					{data.issues.length > 0 && (
						<div className="max-w-full overflow-x-auto rounded-box border border-base-300 bg-base-100">
							<table className="table table-sm">
								<thead>
									<tr>
										<th>Source</th>
										<th>Issue</th>
										<th className="text-right">Count</th>
										<th>First Seen</th>
										<th>Last Seen</th>
										<th>Route</th>
									</tr>
								</thead>
								<tbody>
									{data.issues.map((issue) => (
										<tr key={issue.id}>
											<td>
												<span className="badge badge-ghost badge-sm">{issue.source}</span>
											</td>
											<td className="max-w-md min-w-0">
												<div className="font-medium break-words whitespace-normal">
													{issue.message}
												</div>
												{issue.release && (
													<div className="text-xs text-base-content/50">
														Release {issue.release}
													</div>
												)}
											</td>
											<td className="text-right tabular-nums">{issue.count}</td>
											<td className="text-xs whitespace-nowrap">{formatWhen(issue.firstSeenAt)}</td>
											<td className="text-xs whitespace-nowrap">{formatWhen(issue.lastSeenAt)}</td>
											<td className="font-mono text-xs">{issue.route ?? "—"}</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					)}
					{data.summary.total > data.issues.length && (
						<p className="mt-2 text-xs text-base-content/60">
							Showing the newest {data.issues.length} of {data.summary.total} issues.
						</p>
					)}
				</>
			) : null}
		</section>
	);
}

function UptimeRow({ entry }: { entry: StatusHistoryComponent }) {
	return (
		<li>
			<div className="flex flex-wrap items-baseline justify-between gap-2">
				<span className="font-medium">{entry.name}</span>
				<span className="text-sm text-base-content/70 tabular-nums">
					{entry.uptimePct === null ? "No data yet" : `${entry.uptimePct.toFixed(2)}% uptime`}
				</span>
			</div>
			<div
				className="mt-1 flex h-3 gap-px"
				role="img"
				aria-label={`${entry.name} uptime over the last ${entry.days.length} days`}
			>
				{entry.days.map((cell) => (
					<div
						key={cell.day}
						title={`${cell.day}: ${cell.state ? COMPONENT_STATE_LABEL[cell.state] : "no data"}`}
						className={DAY_STATE_CLASS[cell.state ?? "none"]}
					/>
				))}
			</div>
		</li>
	);
}

function StatusRecordSection({
	data,
	loading,
	error,
}: {
	data: StatusRecord | null;
	loading: boolean;
	error: string | null;
}) {
	return (
		<section id="status-record" className="mt-10 scroll-mt-6">
			<SectionHeading>Status Record</SectionHeading>
			{error && (
				<ErrorAlert>
					The status read failed: {error}
					{data ? " The record below is from the last successful read." : ""}
				</ErrorAlert>
			)}
			{loading && !data ? (
				<Loading />
			) : data ? (
				<>
					<div className="rounded-box border border-base-300 bg-base-100 p-4">
						<div className="flex flex-wrap items-center justify-between gap-2">
							<div className="text-xs uppercase tracking-wide text-base-content/50">
								Outside Check
							</div>
							<span className={HEARTBEAT_BADGE[data.heartbeat.state]}>
								{HEARTBEAT_LABEL[data.heartbeat.state]}
							</span>
						</div>
						<p className="mt-2 text-sm text-base-content/70">
							{data.heartbeat.lastReportAt
								? `Last report ${formatWhen(data.heartbeat.lastReportAt)}.`
								: "No report has ever landed."}
							{data.heartbeat.detail ? ` ${data.heartbeat.detail}` : ""}
						</p>
					</div>
					<div className="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-2">
						<div className="min-w-0 rounded-box border border-base-300 bg-base-100 p-4">
							<div className="text-xs uppercase tracking-wide text-base-content/50">
								Uptime · Last {data.history.windowDays} Days
							</div>
							{data.history.components.length === 0 ? (
								<p className="mt-2 text-sm text-base-content/60">No status history recorded yet.</p>
							) : (
								<ul className="mt-2 space-y-3">
									{data.history.components.map((entry) => (
										<UptimeRow key={entry.component} entry={entry} />
									))}
								</ul>
							)}
						</div>
						<div className="min-w-0 rounded-box border border-base-300 bg-base-100 p-4">
							<div className="text-xs uppercase tracking-wide text-base-content/50">
								Incidents · Last {data.history.windowDays} Days
							</div>
							{data.history.incidents.length === 0 ? (
								<p className="mt-2 text-sm text-base-content/60">
									No incidents were recorded in the last {data.history.windowDays} days.
								</p>
							) : (
								<ul className="mt-2 space-y-3">
									{data.history.incidents.map((incident) => (
										<li key={incident.id}>
											<div className="flex flex-wrap items-center gap-2">
												<span className={INCIDENT_SEVERITY_BADGE[incident.severity]}>
													{incident.severity === "down" ? "Down" : "Degraded"}
												</span>
												<span className="font-medium">{incident.name}</span>
												<span className="text-xs text-base-content/60">
													{incident.resolvedAt
														? `Resolved ${formatWhen(incident.resolvedAt)}`
														: "Ongoing"}
												</span>
											</div>
											<p className="mt-0.5 text-xs text-base-content/60">
												Opened {formatWhen(incident.openedAt)}
											</p>
											{incident.updates.some((update) => update.note) && (
												<ul className="mt-1 space-y-0.5">
													{incident.updates
														.filter((update) => update.note)
														.map((update) => (
															<li
																key={`${incident.id}-${update.at}-${update.severity}-${update.note}`}
																className="text-xs text-base-content/70"
															>
																{update.note}
															</li>
														))}
												</ul>
											)}
										</li>
									))}
								</ul>
							)}
						</div>
					</div>
				</>
			) : null}
		</section>
	);
}

export default function Infrastructure() {
	const jobs = useAdminData<Jobs>("/api/admin/jobs");
	const preservation = useAdminData<Preservation>("/api/admin/preservation");
	const resources = useAdminData<Resources>("/api/admin/infrastructure/resources");
	const health = useAdminData<SystemHealth>("/api/admin/infrastructure/health");
	const errorIssues = useAdminData<ErrorIssues>("/api/admin/infrastructure/errors");
	const statusRecord = useAdminData<StatusRecord>("/api/admin/infrastructure/status");

	const reloadAll = useCallback(() => {
		void jobs.reload();
		void preservation.reload();
		void resources.reload();
		void health.reload();
		void errorIssues.reload();
		void statusRecord.reload();
	}, [
		jobs.reload,
		preservation.reload,
		resources.reload,
		health.reload,
		errorIssues.reload,
		statusRecord.reload,
	]);

	const loading =
		jobs.loading ||
		preservation.loading ||
		resources.loading ||
		health.loading ||
		errorIssues.loading ||
		statusRecord.loading;
	const queueRows = jobs.data?.pgboss.queues ?? [];
	const actionableQueues = queueRows.filter(
		(q) => q.active > 0 || q.created > 0 || q.retry > 0 || q.failed > 0,
	);
	const idleQueues = queueRows.filter(
		(q) => q.active === 0 && q.created === 0 && q.retry === 0 && q.failed === 0,
	);

	return (
		<div>
			<PageHeader
				title="Jobs and Services"
				description="Background jobs, media processing, system health, error issues, the status record, and the dashboards for logs and spend."
				onRefresh={reloadAll}
				loading={loading}
			/>

			<CurrentHealth
				jobs={jobs.data}
				jobsError={jobs.error}
				preservationError={preservation.error}
				resources={resources.data}
				resourcesError={resources.error}
				health={health.data}
				healthError={health.error}
				errorIssues={errorIssues.data}
				errorIssuesError={errorIssues.error}
				statusRecord={statusRecord.data}
				statusRecordError={statusRecord.error}
				firstLoad={
					loading &&
					(!jobs.data ||
						!preservation.data ||
						!resources.data ||
						!health.data ||
						!errorIssues.data ||
						!statusRecord.data)
				}
				loading={loading}
			/>

			<SystemHealthSection data={health.data} loading={health.loading} error={health.error} />

			{jobs.error && (
				<ErrorAlert>
					The jobs read failed: {jobs.error}
					{jobs.data
						? " The media and queue sections below are from the last successful read."
						: ""}
				</ErrorAlert>
			)}
			{jobs.loading && !jobs.data ? (
				<Loading />
			) : (
				jobs.data && (
					<div className="space-y-10">
						<section id="media-processing" className="mt-10 scroll-mt-6">
							<SectionHeading>Media Processing</SectionHeading>
							{Object.keys(jobs.data.transcodes.counts).length === 0 ? (
								<p className="text-sm text-base-content/60">No media job has been recorded yet.</p>
							) : (
								<div className="flex flex-wrap gap-2">
									{Object.entries(jobs.data.transcodes.counts).map(([status, n]) => (
										<span
											key={status}
											className={MEDIA_STATUS_BADGE[status] ?? "badge badge-ghost"}
										>
											{status}: {n}
										</span>
									))}
								</div>
							)}
							{jobs.data.transcodes.problems.length > 0 && (
								<div className="mt-3 overflow-x-auto rounded-box border border-base-300 bg-base-100">
									<table className="table table-sm">
										<thead>
											<tr>
												<th>Job</th>
												<th>Type</th>
												<th>Status</th>
												<th>Error</th>
												<th>Updated</th>
											</tr>
										</thead>
										<tbody>
											{jobs.data.transcodes.problems.map((p) => (
												<tr key={p.id}>
													<td className="tabular-nums">#{p.id}</td>
													<td>{p.mediaType}</td>
													<td>
														<span className={MEDIA_PROBLEM_BADGE[p.stuck ? "stuck" : "failed"]}>
															{p.stuck ? "stuck" : p.status}
														</span>
													</td>
													<td className="text-xs">
														<ExpansibleError text={p.error} />
													</td>
													<td className="whitespace-nowrap text-xs">
														{new Date(p.updatedAt).toLocaleString()}
													</td>
												</tr>
											))}
										</tbody>
									</table>
								</div>
							)}
						</section>
					</div>
				)
			)}

			<section className="mt-10">
				<PreservationSection
					data={preservation.data}
					loading={preservation.loading}
					error={preservation.error}
				/>
			</section>

			<section className="mt-10">
				<ResourcesSection
					data={resources.data}
					loading={resources.loading}
					error={resources.error}
				/>
			</section>

			<ErrorIssuesSection
				data={errorIssues.data}
				loading={errorIssues.loading}
				error={errorIssues.error}
			/>

			<StatusRecordSection
				data={statusRecord.data}
				loading={statusRecord.loading}
				error={statusRecord.error}
			/>

			<section id="dashboards" className="mt-10 scroll-mt-6">
				<SectionHeading>Dashboards</SectionHeading>
				<p className="mb-3 text-sm text-base-content/60">
					Live logs and billing are in DigitalOcean, and media storage is in Cloudflare R2.
				</p>
				<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
					{OPERATOR_LINKS.map((l) => (
						<a
							key={l.href}
							href={l.href}
							target="_blank"
							rel="noopener noreferrer"
							className="flex items-start justify-between gap-3 rounded-box border border-base-300 bg-base-100 p-4 transition-colors hover:border-primary/50"
						>
							<div>
								<div className="font-medium">{l.label}</div>
								<div className="mt-0.5 text-xs text-base-content/60">{l.hint}</div>
							</div>
							<ArrowTopRightOnSquareIcon className="h-4 w-4 shrink-0 text-base-content/40" />
						</a>
					))}
				</div>
			</section>

			{/* Job Queues sits last: it is the section an operator consults least often, so the page
			    reads in the order an operator reaches for it. It only renders when the jobs data is
			    in, as the sections above it do when they fail. */}
			{jobs.data && (
				<section id="job-queues" className="mt-10 scroll-mt-6">
					<SectionHeading>Job Queues</SectionHeading>
					{!jobs.data.pgboss.available ? (
						<div className="alert">
							<span>
								The job queue has no schema yet, because the worker has not run against this
								database.
							</span>
						</div>
					) : (
						<>
							{/* A queue with nothing in flight is not an operator's question; the actionable
							    rows lead and the idle remainder stays one disclosure away. */}
							{actionableQueues.length === 0 ? (
								<p className="text-sm text-success">
									No queue has a job active, waiting, retrying, or failed.
								</p>
							) : (
								<>
									<p className="mb-2 text-sm text-base-content/60">
										{countLabel(actionableQueues.length, "queue")} with work in flight or a failure.
									</p>
									<QueueTable rows={actionableQueues} />
								</>
							)}
							{idleQueues.length > 0 && (
								<details className="mt-3">
									<summary className="cursor-pointer text-sm text-base-content/70">
										Show {countLabel(idleQueues.length, "idle queue")}
									</summary>
									<div className="mt-2">
										<QueueTable rows={idleQueues} />
									</div>
								</details>
							)}
						</>
					)}

					{jobs.data.pgboss.available && (
						<div id="recent-failures" className="mt-4 scroll-mt-6">
							<div className="mb-2 text-xs uppercase tracking-wide text-base-content/50">
								Recent Failures
							</div>
							{jobs.data.pgboss.failures.length === 0 ? (
								<p className="text-sm text-success">No job has failed recently.</p>
							) : (
								<div className="overflow-x-auto rounded-box border border-base-300 bg-base-100">
									<table className="table table-sm">
										<thead>
											<tr>
												<th>Queue</th>
												<th>State</th>
												<th>When</th>
												<th>Error</th>
											</tr>
										</thead>
										<tbody>
											{jobs.data.pgboss.failures.map((f) => (
												<tr key={`${f.queue}-${f.createdOn}`}>
													<td className="font-mono text-xs">{f.queue}</td>
													<td>
														<span className="badge badge-sm badge-error badge-outline">
															{f.state}
														</span>
													</td>
													<td className="whitespace-nowrap text-xs">
														{new Date(f.createdOn).toLocaleString()}
													</td>
													<td className="text-xs">
														<ExpansibleError text={f.error} />
													</td>
												</tr>
											))}
										</tbody>
									</table>
								</div>
							)}
						</div>
					)}
				</section>
			)}
		</div>
	);
}
