// SPDX-License-Identifier: Apache-2.0
/**
 * The admin app's home: what needs an operator now, then the dated obligations behind it, how
 * the platform is growing, and how dispute standing looks.
 *
 * ⭐ **The page leads with work, not with inventory.** A queue with nothing in it is not work, so
 * the eight reads collapse to the ones with something waiting and one healthy line naming the
 * rest; a past-due obligation leads the page rather than sitting below a growth chart. Each read
 * reports its own loading, failure and retry, so one bad queue cannot leave a card on a bare
 * ellipsis forever or take the sections beside it down.
 *
 * ⭐ **A count is the total the read was told, never the length of a capped list.** The abuse,
 * rating-appeal and issue queues stop at a row cap and carry their own total; a card that
 * counted the rows would quietly under-report the day the cap bites, which is the one morning
 * the number matters. The header's Refresh re-reads every queue, and a refresh that fails over a
 * count already on screen keeps the count, its link and its destination, stamped with when it
 * arrived and offering Retry — a figure that had an answer is never replaced by a bare failure.
 *
 * Deadlines sit directly behind the queues because they are the same kind of thing: work owed by
 * a date. Every obligation with a due date, from the rights requests and DMCA windows in the
 * database to the Compliance Calendar's filings, is in one list — past due at the top, terminal
 * misses marked. Each section still loads on its own.
 */
import LoadingSpinner from "@anthers/web-shared/ui/LoadingSpinner";
import { Link } from "react-router-dom";
import {
	CartesianGrid,
	Line,
	LineChart,
	ResponsiveContainer,
	Tooltip,
	XAxis,
	YAxis,
} from "recharts";
import { Loading, PageHeader, SectionHeading, StatCard } from "../components/ui";
import { type AdminRead, useAdminData } from "../lib/load";

interface Activity {
	admins: number;
	users: { total: number; creators: number; new24h: number; new7d: number };
	posts: { total: number; published: number; new24h: number; new7d: number };
	comments: { new24h: number; new7d: number };
	uploads: { total: number };
	series: { date: string; signups: number; posts: number }[];
}

/** The abuse queue's answer: rows, the totals behind the view, and the row cap that produced it. */
interface AbuseQueue {
	reports: unknown[];
	/** How many reports the same view covers; larger than `reports` when the row cap cut it. */
	summary: { open: number; total: number };
	/** The queue's row cap, so a count can be stated as the total rather than as a list length. */
	limit: number;
}

/** The issue queue's answer, shaped the same way: rows, both totals and the cap. */
interface IssueQueue {
	reports: unknown[];
	summary: { open: number; total: number };
	limit: number;
}

/** The rating-appeal queue's answer: the open page, its total, and the cap it was read under. */
interface AppealsQueue {
	appeals: unknown[];
	/** How many open appeals the read matches in all, before the server's row cap. */
	total: number;
	/** True when `total` names more appeals than this page returned. */
	hasMore: boolean;
	limit: number;
}

interface DeadlineRow {
	source: string;
	key: string;
	title: string;
	dueAt: string;
	windowStart: string | null;
	pastDue: boolean;
	terminal: boolean;
	consequence: string;
	actUrl: string | null;
	note: string | null;
	unconfirmed: boolean | null;
	selfImposed: boolean | null;
	condition: string | null;
}

interface DeadlinesResponse {
	deadlines: DeadlineRow[];
	deferred: { id: string; note: string }[];
}

/** Where a deadline came from, as a label. Title case — a label is copy and takes the rule. */
const SOURCE_LABELS: Record<string, string> = {
	"rights-request": "Rights Request",
	"dmca-counter-notice": "DMCA Counter-Notice Window",
	"dmca-restore": "DMCA Restore Window",
	"legal-hold": "Legal Hold",
	"dispute-evidence": "Dispute Evidence",
	"recurring-obligation": "Recurring Work",
};

/**
 * Where a deadline is handled, as words rather than as the route the app happens to use.
 *
 * The five values are the `actUrl`s `services/deadlines.ts` produces. The fallback still says
 * what the link does, because a slash-delimited path is an implementation detail, not a
 * destination a person is deciding to open.
 */
const DESTINATION_LABELS: Record<string, string> = {
	"/legal/rights-requests": "Open Rights Requests",
	"/legal/dmca": "Open DMCA Notices",
	"/legal/holds": "Open Legal Holds",
	"/books/disputes": "Open Disputes",
	"/books/recurring": "Open Recurring Work",
};

function destinationLabel(actUrl: string): string {
	return DESTINATION_LABELS[actUrl] ?? "Open in the admin app";
}

function deadlineDueLabel(row: DeadlineRow): string {
	const due = new Date(row.dueAt).toLocaleDateString("en-US", {
		year: "numeric",
		month: "long",
		day: "numeric",
		timeZone: "UTC",
	});
	if (!row.windowStart) return due;
	const start = new Date(row.windowStart).toLocaleDateString("en-US", {
		year: "numeric",
		month: "long",
		day: "numeric",
		timeZone: "UTC",
	});
	return `${start} → ${due}`;
}

/**
 * The one way into the screen a deadline is handled on.
 *
 * The link's own words stay short, and the deadline it belongs to rides in its accessible name:
 * a screen reader's link list then reads "Open Recurring Work: Colorado sales-tax return …"
 * rather than the several hundred characters a whole-card link used to carry.
 */
function DeadlineAction({ row }: { row: DeadlineRow }) {
	if (!row.actUrl) {
		// An honest absent rather than an invented route: there is no admin screen for a filing
		// yet, and a link to nothing is a reference nobody can follow.
		return (
			<span className="text-base-content/70">
				There is no admin screen for this yet; it is handled wherever the filing is made.
			</span>
		);
	}
	return (
		<Link
			to={row.actUrl}
			aria-label={`${destinationLabel(row.actUrl)}: ${row.title}`}
			className="link link-hover font-medium"
		>
			{destinationLabel(row.actUrl)}
		</Link>
	);
}

/** One queue's read: its own loading, failure, count and retry, so the cards never share state. */
interface AttentionItem {
	key: string;
	title: string;
	to: string;
	/** Lower comes first when more than one has work. */
	rank: number;
	/** The last good count; null means no answer has arrived yet. */
	count: number | null;
	/** When that count arrived, present exactly when `count` is. */
	asOf: Date | null;
	/** A later read failed, so `count` is the last good answer rather than a current one. */
	staleError: string | null;
	/** The first read failed and there is no count at all. */
	error: string | null;
	detail?: string;
	urgent: boolean;
	reload: () => void;
}

/**
 * One queue's count, as far as its read licenses it: a figure only once an answer has arrived,
 * the last good one while a refresh has failed, and nothing before the first answer.
 *
 * The state union is what makes "a count with no successful read behind it" unrepresentable,
 * and it is why a failed refresh keeps its count instead of falling to the failure card: the
 * answer is still there, and only the label changed.
 */
function queueCount<T>(read: AdminRead<T>, countOf: (data: T) => number) {
	const answered = read.state.kind === "ready" || read.state.kind === "stale" ? read.state : null;
	return {
		count: answered ? countOf(answered.data) : null,
		asOf: answered?.asOf ?? null,
		staleError: read.state.kind === "stale" ? read.state.error : null,
		error: read.state.kind === "failed" ? read.state.error : null,
	};
}

/** When a count arrived, for the stale label. The same stamp the shared stale banner carries. */
function asOfLabel(at: Date): string {
	return at.toLocaleString(undefined, {
		year: "numeric",
		month: "short",
		day: "numeric",
		hour: "numeric",
		minute: "2-digit",
	});
}

/**
 * The order the queues take when several have work: a finding about a child first, then a
 * statutory clock, then the ordinary queues, with an engineering report last. Money and
 * moderation both matter; neither outranks the thing that reaches a person.
 */
const QUEUE_ORDER = {
	quarantine: 0,
	rights: 1,
	dmca: 2,
	abuse: 3,
	moderation: 4,
	disputes: 5,
	appeals: 6,
	issues: 7,
} as const;

/**
 * Renders the state the read is actually in. Zero is not a card: a healthy queue is named in
 * the summary below the grid, where eight zeroes cannot bury the two queues that need a person.
 * A zero from a failed refresh is the exception, because "nothing is waiting" is a claim only a
 * successful read licenses — that card stays, carrying the warning that it is old.
 */
function AttentionCard({ item }: { item: AttentionItem }) {
	if (item.error) {
		return (
			<div role="alert" className="rounded-box border border-error bg-base-100 p-4">
				<div className="text-sm font-medium">{item.title}</div>
				<p className="mt-1 text-sm text-error">{item.error}</p>
				<button type="button" className="btn btn-sm mt-2" onClick={item.reload}>
					Retry
				</button>
			</div>
		);
	}
	if (item.count === null) {
		return (
			<div aria-busy="true" className="rounded-box border border-base-300 bg-base-100 p-4">
				<div className="text-sm font-medium">{item.title}</div>
				<div className="mt-1 flex items-center gap-2 text-sm text-base-content/70">
					<LoadingSpinner size="sm" />
					Checking…
				</div>
			</div>
		);
	}
	return (
		<div
			className={`flex h-full flex-col rounded-box border bg-base-100 p-4 transition-colors hover:border-primary/50 ${
				item.urgent ? "border-error" : item.staleError ? "border-warning" : "border-base-300"
			}`}
		>
			<Link to={item.to} className="block">
				<div className="flex items-start justify-between gap-2">
					<span className="text-sm font-medium">{item.title}</span>
					<span
						className={`text-2xl font-semibold tabular-nums ${item.urgent ? "text-error" : ""}`}
					>
						{item.count}
					</span>
				</div>
				{item.detail && (
					<div
						className={`mt-0.5 text-xs ${
							item.urgent ? "font-medium text-error" : "text-base-content/70"
						}`}
					>
						{item.detail}
					</div>
				)}
			</Link>
			{/* The count and its link stay, stamped with when the answer arrived and paired with
			    the retry that would make it current again. A failure over an answer is never a
			    reason to throw the answer away. */}
			{item.staleError && item.asOf && (
				<div role="alert" className="mt-2 border-t border-warning/40 pt-2">
					<p className="text-xs text-warning">
						Showing this count as of {asOfLabel(item.asOf)}. A refresh failed: {item.staleError}
					</p>
					<button type="button" className="btn btn-xs mt-1.5" onClick={item.reload}>
						Retry
					</button>
				</div>
			)}
		</div>
	);
}

/** The confirmed-empty queues, named rather than rendered as eight cards that say nothing. */
function HealthyQueues({ items }: { items: AttentionItem[] }) {
	return (
		<section
			aria-label="Healthy queues"
			className="mt-3 rounded-box border border-base-300 bg-base-100 px-4 py-3"
		>
			<p className="text-sm text-base-content/70">
				Nothing is waiting in{" "}
				{items.map((item, index) => (
					<span key={item.key}>
						<Link to={item.to} className="link link-hover">
							{item.title}
						</Link>
						{index === items.length - 1
							? "."
							: index === items.length - 2
								? items.length > 2
									? ", or "
									: " or "
								: ", "}
					</span>
				))}
			</p>
		</section>
	);
}

/** The one obligation class the page exists to surface, stated before any count or chart. */
function PastDueSummary({
	rows,
	error,
	reload,
}: {
	rows: DeadlineRow[] | null;
	error: string | null;
	reload: () => void;
}) {
	const pastDue = rows?.filter((row) => row.pastDue) ?? [];
	return (
		<section
			aria-labelledby="past-due-heading"
			className={`rounded-box border bg-base-100 p-4 ${
				pastDue.length > 0 || error ? "border-error" : "border-base-300"
			}`}
		>
			<div className="flex flex-wrap items-baseline justify-between gap-2">
				<h3 id="past-due-heading" className="text-sm font-semibold">
					Past Due Deadlines
				</h3>
				{pastDue.length > 0 && <span className="badge badge-error">{pastDue.length} past due</span>}
			</div>
			{rows ? (
				<>
					{error && (
						<div role="alert" className="mt-2 flex flex-wrap items-center gap-2 text-sm">
							<span className="text-error">The deadline list may be out of date. {error}</span>
							<button type="button" className="btn btn-xs" onClick={reload}>
								Retry
							</button>
						</div>
					)}
					{pastDue.length === 0 ? (
						<p className="mt-2 text-sm text-base-content/70">Nothing is past due.</p>
					) : (
						<ul className="mt-2 space-y-2">
							{pastDue.map((row) => (
								<li
									key={row.key}
									className="border-t border-error/20 pt-2 first:border-t-0 first:pt-0"
								>
									<p className="text-sm font-medium">{row.title}</p>
									<p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs">
										<span className="font-semibold text-error">
											Was due {deadlineDueLabel(row)}
										</span>
										<span className="text-base-content/70">
											{SOURCE_LABELS[row.source] ?? row.source}
										</span>
										{row.actUrl && <DeadlineAction row={row} />}
									</p>
								</li>
							))}
						</ul>
					)}
				</>
			) : error ? (
				<div role="alert" className="mt-2 flex flex-wrap items-center gap-2 text-sm">
					<span className="text-error">{error}</span>
					<button type="button" className="btn btn-xs" onClick={reload}>
						Retry
					</button>
				</div>
			) : (
				<div className="mt-2 flex items-center gap-2 text-sm text-base-content/70" aria-busy="true">
					<LoadingSpinner size="sm" />
					Checking deadlines…
				</div>
			)}
		</section>
	);
}

function DeadlineRowCard({ row }: { row: DeadlineRow }) {
	return (
		<div
			className={`rounded-box border bg-base-100 p-4 ${row.pastDue ? "border-error" : "border-base-300"}`}
		>
			<div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
				<h3 className="font-semibold">{row.title}</h3>
				<div className="flex shrink-0 flex-wrap items-center gap-1.5">
					{row.terminal && <span className="badge badge-error badge-outline">Terminal Miss</span>}
					{row.unconfirmed && (
						<span className="badge badge-warning badge-outline">Unconfirmed Text</span>
					)}
					{row.selfImposed && <span className="badge badge-ghost">Self-Imposed</span>}
					{row.pastDue && <span className="badge badge-error">Past Due</span>}
				</div>
			</div>
			<div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
				<span className={row.pastDue ? "font-semibold text-error" : ""}>
					{row.pastDue ? "Was due" : "Due"} {deadlineDueLabel(row)}
				</span>
				<span className="text-xs text-base-content/70">
					{SOURCE_LABELS[row.source] ?? row.source}
				</span>
				{row.condition && <span className="text-base-content/70">— {row.condition}</span>}
			</div>
			<p className="mt-1.5 text-sm text-base-content/70">{row.consequence}</p>
			{row.terminal && (
				<p className="mt-1.5 text-xs text-error">
					A miss here is terminal: it ends in dissolution, lost safe harbor or revocation.
				</p>
			)}
			<div className="mt-2 text-sm">
				<DeadlineAction row={row} />
			</div>
		</div>
	);
}

interface ChartSeries {
	key: "signups" | "posts";
	name: string;
	color: string;
	dash?: string;
}

/**
 * Two series, told apart by color and by line shape, in colors that clear 3:1 against the
 * card they are drawn on in both themes. Brand amber does not: it measures 2.7:1 on the light
 * ground, which is why the second series is the info blue rather than the accent.
 */
const CHART_SERIES: readonly ChartSeries[] = [
	{ key: "signups", name: "Sign-ups", color: "var(--color-primary)" },
	{ key: "posts", name: "Posts", color: "var(--color-info)", dash: "5 3" },
];

function shortDate(date: string): string {
	return new Date(`${date}T00:00:00.000Z`).toLocaleDateString("en-US", {
		month: "short",
		day: "numeric",
		timeZone: "UTC",
	});
}

/** The chart as a sentence, for anyone reading the page without hovering or seeing color. */
function chartSummary(series: Activity["series"]): string {
	if (series.length === 0) return "No activity has been recorded for this period.";
	const totals = {
		signups: series.reduce((sum, day) => sum + day.signups, 0),
		posts: series.reduce((sum, day) => sum + day.posts, 0),
	};
	if (totals.signups === 0 && totals.posts === 0) {
		return `No sign-ups or posts in the last ${series.length} days.`;
	}
	const phrase = (key: "signups" | "posts", noun: string) => {
		const total = totals[key];
		if (total === 0) return `no ${noun}s`;
		let busiest = series[0];
		for (const day of series) if (day[key] > busiest[key]) busiest = day;
		return `${total} ${noun}${total === 1 ? "" : "s"} (${busiest[key]} on the busiest day, ${shortDate(busiest.date)})`;
	};
	return `Across the last ${series.length} days: ${phrase("signups", "sign-up")} and ${phrase("posts", "post")}.`;
}

function ReadFailure({ message, reload }: { message: string; reload: () => void }) {
	return (
		<div
			role="alert"
			className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-box border border-error bg-base-100 p-3 text-sm"
		>
			<span className="text-error">{message}</span>
			<button type="button" className="btn btn-sm" onClick={reload}>
				Retry
			</button>
		</div>
	);
}

export default function Home() {
	const activity = useAdminData<Activity>("/api/admin/activity");
	const rights = useAdminData<{ open: number; overdue: number }>("/api/admin/rights-requests");
	const moderation = useAdminData<{ summary: { openReports: number; reportedSubjects: number } }>(
		"/api/admin/moderation?filter=reported",
	);
	const appeals = useAdminData<AppealsQueue>("/api/admin/rating-appeals");
	const quarantine = useAdminData<{ summary: { openFindings: number } }>("/api/admin/quarantine");
	const abuse = useAdminData<AbuseQueue>("/api/admin/abuse-reports");
	const issues = useAdminData<IssueQueue>("/api/admin/issue-reports");
	const dmca = useAdminData<{
		summary: { received: number; counterNoticed: number };
	}>("/api/admin/dmca");
	const deadlines = useAdminData<DeadlinesResponse>("/api/admin/deadlines");
	const disputes = useAdminData<{
		items: unknown[];
		standing: {
			count: number;
			ratio: number | null;
			openCount: number;
			state: "quiet" | "approaching" | "early-warning";
		};
	}>("/api/admin/disputes");

	const a = activity.data;
	const pastDueCount = deadlines.data?.deadlines.filter((d) => d.pastDue).length ?? 0;

	// One control re-reads every queue, the way every other screen's header refresh does. Each
	// read keeps the answer it already had while the new one is in flight, so a card never
	// blinks back to an ellipsis, and a failure over that answer becomes the card's stale label.
	const reads = [
		activity,
		rights,
		moderation,
		appeals,
		quarantine,
		abuse,
		issues,
		dmca,
		deadlines,
		disputes,
	];
	const refreshAll = () => {
		for (const read of reads) read.reload();
	};
	const refreshing = reads.some((read) => read.loading);

	// The destination pages read no filter query — `/moderation` opens on its reported tab, and
	// the others have no filtered URL either — so the most specific existing route is the page
	// itself. A `?filter=` here would be a parameter nothing reads, which is a link that lies
	// about what it opens.
	const attention: AttentionItem[] = [
		{
			key: "rights",
			title: "Rights Requests",
			to: "/legal/rights-requests",
			rank: QUEUE_ORDER.rights,
			...queueCount(rights, (data) => data.open),
			detail: rights.data ? `${rights.data.overdue} past the 30-day deadline` : undefined,
			urgent: (rights.data?.overdue ?? 0) > 0,
			reload: rights.reload,
		},
		{
			key: "quarantine",
			title: "Quarantine Findings",
			to: "/legal/quarantine",
			rank: QUEUE_ORDER.quarantine,
			...queueCount(quarantine, (data) => data.summary.openFindings),
			detail: quarantine.data ? "A person must review each finding." : undefined,
			urgent: (quarantine.data?.summary.openFindings ?? 0) > 0,
			reload: quarantine.reload,
		},
		{
			key: "abuse",
			title: "Abuse Reports",
			to: "/legal/abuse-reports",
			rank: QUEUE_ORDER.abuse,
			// The queue's own total, not the rows on hand: the list stops at a cap, and a card
			// that counted its rows would under-report exactly when the queue outgrew the screen.
			...queueCount(abuse, (data) => data.summary.open),
			urgent: false,
			reload: abuse.reload,
		},
		{
			key: "dmca",
			title: "DMCA Notices",
			to: "/legal/dmca",
			rank: QUEUE_ORDER.dmca,
			...queueCount(dmca, (data) => data.summary.received + data.summary.counterNoticed),
			urgent: false,
			reload: dmca.reload,
		},
		{
			key: "issues",
			title: "Issue Reports",
			to: "/issues",
			rank: QUEUE_ORDER.issues,
			...queueCount(issues, (data) => data.summary.open),
			urgent: false,
			reload: issues.reload,
		},
		{
			key: "moderation",
			title: "Moderation Reports",
			to: "/moderation",
			rank: QUEUE_ORDER.moderation,
			...queueCount(moderation, (data) => data.summary.openReports),
			detail: moderation.data
				? `about ${moderation.data.summary.reportedSubjects} things`
				: undefined,
			urgent: false,
			reload: moderation.reload,
		},
		{
			key: "appeals",
			title: "Rating Appeals",
			to: "/moderation/appeals",
			rank: QUEUE_ORDER.appeals,
			// The appeal queue is read one page at a time and carries the size behind the page.
			...queueCount(appeals, (data) => data.total),
			urgent: false,
			reload: appeals.reload,
		},
		{
			key: "disputes",
			title: "Disputes",
			to: "/books/disputes",
			rank: QUEUE_ORDER.disputes,
			...queueCount(disputes, (data) => data.standing.openCount),
			urgent: disputes.data?.standing.state === "early-warning",
			detail:
				disputes.data?.standing.state === "early-warning"
					? "past the early-warning line"
					: disputes.data?.standing.state === "approaching"
						? "approaching the early-warning line"
						: undefined,
			reload: disputes.reload,
		},
	];

	const byRank = (left: AttentionItem, right: AttentionItem) => left.rank - right.rank;
	/** True when this card has a count to show: a successful answer, current or stale. */
	const answered = (item: AttentionItem): item is AttentionItem & { count: number } =>
		item.count !== null;
	const urgent = attention
		.filter((item) => answered(item) && item.count > 0 && item.urgent)
		.sort(byRank);
	// Only a read that has no answer at all is a failure card. A stale count is not here: it
	// belongs with the work it reports, carrying the warning that it is old.
	const failed = attention.filter((item) => !answered(item) && item.error !== null).sort(byRank);
	// A stale zero stays on the page: the last answer said nothing was waiting, and the read
	// that would confirm it failed, which is not the same fact as a confirmed empty queue.
	const waiting = attention
		.filter(
			(item) => answered(item) && !item.urgent && (item.count > 0 || item.staleError !== null),
		)
		.sort(byRank);
	const checking = attention.filter((item) => !answered(item) && item.error === null).sort(byRank);
	const healthy = attention
		.filter((item) => answered(item) && item.count === 0 && item.staleError === null)
		.sort(byRank);
	const shown = [...urgent, ...failed, ...waiting, ...checking];

	return (
		<div>
			<PageHeader
				title="Home"
				description="What is waiting on somebody, and how the platform is growing."
				onRefresh={refreshAll}
				loading={refreshing}
			/>

			<section className="mb-10">
				<SectionHeading>Needs Attention</SectionHeading>
				<PastDueSummary
					rows={deadlines.data?.deadlines ?? null}
					error={deadlines.error}
					reload={deadlines.reload}
				/>
				{shown.length > 0 && (
					<ul aria-label="Queue status" className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
						{shown.map((item) => (
							<li key={item.key}>
								<AttentionCard item={item} />
							</li>
						))}
					</ul>
				)}
				{healthy.length > 0 && <HealthyQueues items={healthy} />}
			</section>

			{/* Everything with a due date, from every source — the list half of the decision that
			    anything with a deadline reaches the operator by email and is acted on in the app.
			    Past-due items sit at the top and carry the error border; the endpoint has already
			    sorted them. */}
			<section className="mb-10">
				<div className="mb-3 flex flex-wrap items-center gap-2">
					<h2 className="text-lg font-semibold">Deadlines</h2>
					{pastDueCount > 0 && <span className="badge badge-error">{pastDueCount} past due</span>}
				</div>
				{deadlines.error && <ReadFailure message={deadlines.error} reload={deadlines.reload} />}
				{!deadlines.data ? (
					deadlines.error ? null : (
						<Loading />
					)
				) : deadlines.data.deadlines.length === 0 ? (
					<p className="text-sm text-base-content/70">Nothing with a due date is open right now.</p>
				) : (
					<div className="grid gap-3">
						{deadlines.data.deadlines.map((row) => (
							<DeadlineRowCard key={row.key} row={row} />
						))}
					</div>
				)}
			</section>

			<section className="mb-10">
				<SectionHeading>Activity</SectionHeading>
				{activity.error && <ReadFailure message={activity.error} reload={activity.reload} />}
				{!a ? (
					activity.error ? null : (
						<Loading />
					)
				) : (
					<>
						<div className="grid grid-cols-2 gap-3 md:grid-cols-4">
							<StatCard
								title="Accounts"
								value={a.users.total.toLocaleString()}
								sub={`+${a.users.new24h} today · +${a.users.new7d} this week`}
							/>
							<StatCard
								title="Creators"
								value={a.users.creators.toLocaleString()}
								sub={`${a.admins} admin account${a.admins === 1 ? "" : "s"}`}
							/>
							<StatCard
								title="Published Posts"
								value={a.posts.published.toLocaleString()}
								sub={`+${a.posts.new24h} today`}
							/>
							<StatCard
								title="Works"
								value={a.uploads.total.toLocaleString()}
								sub={`${a.comments.new24h} comments today`}
							/>
						</div>
						<div className="mt-5 rounded-box border border-base-300 bg-base-100 p-4">
							<div className="mb-1 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
								<div className="text-xs font-medium uppercase tracking-wide text-base-content/70">
									Last {a.series.length} Days — Sign-Ups and Posts
								</div>
								<ul
									aria-label="Chart legend"
									className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-base-content/70"
								>
									{CHART_SERIES.map((series) => (
										<li key={series.key} className="flex items-center gap-1.5">
											<svg aria-hidden="true" width="18" height="8" viewBox="0 0 18 8">
												<line
													x1="0"
													y1="4"
													x2="18"
													y2="4"
													stroke={series.color}
													strokeWidth="3"
													strokeDasharray={series.dash}
												/>
											</svg>
											{series.name}
										</li>
									))}
								</ul>
							</div>
							<div
								role="img"
								aria-label={`Activity chart: ${CHART_SERIES.map((series) => series.name.toLowerCase()).join(" and ")} per day for the last ${a.series.length} days`}
								className="text-base-content/70"
							>
								<ResponsiveContainer width="100%" height={200}>
									<LineChart data={a.series} margin={{ top: 8, right: 12, bottom: 8, left: -12 }}>
										<CartesianGrid strokeDasharray="3 3" opacity={0.15} />
										<XAxis
											dataKey="date"
											tick={{ fill: "currentColor", fontSize: 10 }}
											tickFormatter={(d: string) => d.slice(5)}
										/>
										<YAxis tick={{ fill: "currentColor", fontSize: 10 }} allowDecimals={false} />
										<Tooltip
											contentStyle={{
												background: "var(--color-base-100, #fff)",
												border: "1px solid var(--color-base-300, #ccc)",
												borderRadius: 8,
												fontSize: 12,
											}}
										/>
										{CHART_SERIES.map((series) => (
											<Line
												key={series.key}
												type="monotone"
												dataKey={series.key}
												name={series.name}
												stroke={series.color}
												strokeWidth={2}
												strokeDasharray={series.dash}
												dot={false}
												isAnimationActive={false}
											/>
										))}
									</LineChart>
								</ResponsiveContainer>
							</div>
							<p className="mt-2 text-xs text-base-content/70">{chartSummary(a.series)}</p>
						</div>
					</>
				)}
			</section>

			{/* The dispute-standing panel — the ratio-threshold alert's app half (Parker,
			    2026-10-02). The lines are Visa's VAMP rule: non-compliant at a 0.5%
			    dispute+EFW ratio or a count of 5 in a month, so the alert fires at those
			    numbers as an early warning and at half of them as "approaching". Count and
			    ratio are both stated because a small account trips the count first — a ratio
			    alone would stay quiet through exactly the account most likely to cross it. */}
			<section>
				<SectionHeading>Dispute Standing</SectionHeading>
				{disputes.error && <ReadFailure message={disputes.error} reload={disputes.reload} />}
				{!disputes.data ? (
					disputes.error ? null : (
						<Loading />
					)
				) : disputes.data.standing.count === 0 && disputes.data.standing.openCount === 0 ? (
					// Quiet is stated plainly rather than hidden: "no disputes" is the answer,
					// and an absent panel would be indistinguishable from a broken one.
					<p className="text-sm text-base-content/70">
						No disputes — nothing has been charged back, and there is nothing to act on.
					</p>
				) : (
					<div
						className={`rounded-box border p-4 ${
							disputes.data.standing.state === "early-warning"
								? "border-error"
								: disputes.data.standing.state === "approaching"
									? "border-warning"
									: "border-base-300"
						}`}
					>
						<div className="flex flex-wrap items-baseline gap-3">
							<span className="text-2xl font-semibold tabular-nums">
								{disputes.data.standing.count}
							</span>
							<span className="text-sm text-base-content/70">
								disputes in the last 30 days
								{" · "}
								{disputes.data.standing.ratio === null
									? "no successful payments to measure a ratio against"
									: `${(disputes.data.standing.ratio * 100).toFixed(2)}% of successful payments`}
								{" · "}
								{disputes.data.standing.openCount} open
							</span>
						</div>
						<p className="mt-1 text-sm text-base-content/70">
							{disputes.data.standing.state === "early-warning"
								? "Past the early-warning line — look at the list before anything else."
								: "Approaching the early-warning line — worth a look."}
						</p>
						<p className="mt-2 text-xs text-base-content/70">
							The lines: early-warning at 0.5% or 5 disputes in the window, approaching at half
							that. The count is what a small account trips first, which is why both are stated.
							Measured over a rolling 30 days on Anthers' own records — an early warning, not an
							audit; the networks measure calendar months on theirs.
						</p>
					</div>
				)}
			</section>
		</div>
	);
}
