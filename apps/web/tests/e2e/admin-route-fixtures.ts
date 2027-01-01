// SPDX-License-Identifier: Apache-2.0
/**
 * The admin console's route map, and one honest answer for every read its screens make.
 *
 * 🚨 **The map is written here rather than imported from `SideNav.tsx` on purpose.** A test
 * that derives the expected titles from the same constant the app derives them from would
 * agree with the app even when both drifted from the pages' own H1s, which is exactly the
 * defect the Moderation Queue title fix names. Each entry states the address, the tab title,
 * the first heading, and one line only a successful read can produce; a route that stops
 * rendering its own content, or starts fetching a path this file has no answer for, fails
 * rather than passing on the admin static site's index.html fallback.
 *
 * **Every read is intercepted.** The app runs on a separate origin and the API on another, so
 * a page that asks for the wrong path still receives `index.html` with a 200 and renders a
 * wrong-looking error instead of throwing; a browser walk is the only place that shows up.
 * The interceptors also keep a walk away from the real network: the ATProto drift report
 * fetches records over the network in production, and its answer here is a fixture, not a
 * live sync.
 *
 * **The states spec overrides an answer, never the route.** The capture returned by
 * `installAdminReads` records every request and every path this file does not know, so a
 * screen that quietly starts reading something new names itself in the failure.
 */
import type { Page, Route } from "@playwright/test";

/** One route the admin app serves, with the claims a browser can check about it. */
export interface AdminRoute {
	/** The path as the router matches it, both nav destinations and the two detail forms. */
	path: string;
	/** The rail's label, or null for a route the rail does not carry. */
	nav: string | null;
	/** The document title the route's own nav entry produces. */
	title: string;
	/** The main heading's accessible name, exactly as the page writes it. */
	heading: string;
	/** A sentence only a successful read of this route's data can put on screen. */
	content: string;
}

/**
 * Every route element in `App.tsx`, in nav order, plus both `:id` forms.
 *
 * The two detail forms have no nav item, so they are reached by address; everything else is
 * reached by its own rail link in the walk below.
 */
export const ADMIN_ROUTES: AdminRoute[] = [
	{
		path: "/",
		nav: "Home",
		title: "Home — Anthers Admin",
		heading: "Home",
		content: "Nothing with a due date is open right now.",
	},
	{
		path: "/traffic",
		nav: "Traffic",
		title: "Traffic — Anthers Admin",
		heading: "Traffic",
		content: "No traffic recorded in this window yet.",
	},
	{
		path: "/users",
		nav: "Users",
		title: "Users — Anthers Admin",
		heading: "Users",
		content: "There are no accounts yet.",
	},
	{
		path: "/legal/rights-requests",
		nav: "Rights Requests",
		title: "Rights Requests — Anthers Admin",
		heading: "Rights Requests",
		content: "No request is waiting for an answer.",
	},
	{
		path: "/legal/quarantine",
		nav: "Quarantine",
		title: "Quarantine — Anthers Admin",
		heading: "Quarantine",
		content: "No finding is open.",
	},
	{
		path: "/legal/abuse-reports",
		nav: "Abuse Reports",
		title: "Abuse Reports — Anthers Admin",
		heading: "Abuse Reports",
		content: "No report is open.",
	},
	{
		path: "/legal/dmca",
		nav: "DMCA Notices",
		title: "DMCA Notices — Anthers Admin",
		heading: "DMCA Notices",
		content: "No notice is in this view.",
	},
	{
		path: "/legal/holds",
		nav: "Legal Holds",
		title: "Legal Holds — Anthers Admin",
		heading: "Legal Holds",
		content: "No hold has ever been placed.",
	},
	{
		path: "/moderation",
		nav: "Queue",
		title: "Moderation Queue — Anthers Admin",
		heading: "Moderation Queue",
		content: "Nothing reported. The queue is empty.",
	},
	{
		path: "/moderation/noun-blocklist",
		nav: "Badge Maker Blocklist",
		title: "Badge Maker Blocklist — Anthers Admin",
		heading: "Badge Maker Blocklist",
		content: "The list is empty.",
	},
	{
		path: "/moderation/appeals",
		nav: "Rating Appeals",
		title: "Rating Appeals — Anthers Admin",
		heading: "Rating Appeals",
		content: "No open appeals.",
	},
	{
		path: "/moderation/not-published-appeals",
		nav: "Not-Published Appeals",
		title: "Not-Published Appeals — Anthers Admin",
		heading: "Not-Published Appeals",
		content: "No open appeals.",
	},
	{
		path: "/moderation/people",
		nav: "People",
		title: "People — Anthers Admin",
		heading: "People",
		content: "No account is suspended, and nobody has been reported.",
	},
	{
		path: "/infrastructure",
		nav: "Jobs and Services",
		title: "Jobs and Services — Anthers Admin",
		heading: "Jobs and Services",
		content: "No media job has been recorded yet.",
	},
	{
		path: "/infrastructure/atproto",
		nav: "ATProto Records",
		title: "ATProto Records — Anthers Admin",
		heading: "ATProto Records",
		content: "The report walked no rows.",
	},
	{
		path: "/infrastructure/failed-mail",
		nav: "Failed Mail",
		title: "Failed Mail — Anthers Admin",
		heading: "Failed Mail",
		content: "Nothing failed among the notification and receipt mail this read covers.",
	},
	{
		path: "/infrastructure/email-library",
		nav: "Email Library",
		title: "Email Library — Anthers Admin",
		heading: "Email Library",
		content: "0 templates are in the catalog.",
	},
	{
		// A sub-route of the Email Library rather than a rail item: reached from the catalog's link.
		path: "/infrastructure/email-library/compose",
		nav: null,
		title: "Email Library — Anthers Admin",
		heading: "Send a One-Off Message",
		content: "12 accounts",
	},
	{
		path: "/issues",
		nav: "Issue Reports",
		title: "Issue Reports — Anthers Admin",
		heading: "Issue Reports",
		content: "No issue report is open.",
	},
	{
		path: "/financial-plan",
		nav: "Financial Plan",
		title: "Financial Plan — Anthers Admin",
		heading: "Financial Plan",
		content: "Phase 1 (Launch)",
	},
	{
		path: "/books/sales-tax",
		nav: "Sales-Tax Worksheet",
		title: "Sales-Tax Worksheet — Anthers Admin",
		heading: "Sales-Tax Worksheet",
		content: "No completed purchases or collected renewals this period.",
	},
	{
		path: "/books/sales-tax-forecast",
		nav: "Sales-Tax Forecast",
		title: "Sales-Tax Forecast — Anthers Admin",
		heading: "Sales-Tax Forecast",
		content: "No state is at or above 70% of a threshold.",
	},
	{
		path: "/books/close-package",
		nav: "Monthly Close Package",
		title: "Monthly Close Package — Anthers Admin",
		heading: "Monthly Close Package",
		content: "Every control this package can check passes.",
	},
	{
		path: "/books/recurring",
		nav: "Recurring Work",
		title: "Recurring Work — Anthers Admin",
		heading: "Recurring Work",
		content: "Nothing is late.",
	},
	{
		path: "/books/disputes",
		nav: "Disputes",
		title: "Disputes — Anthers Admin",
		heading: "Disputes",
		content: "No disputes have been recorded.",
	},
	{
		path: "/accounts",
		nav: "Admin Accounts",
		title: "Admin Accounts — Anthers Admin",
		heading: "Admin Accounts",
		content: "fixture-admin@example.test",
	},
	// The two detail forms. Their titles are the section's, because the shell names the part
	// of the console the operator is in; their headings belong to the record itself.
	{
		path: "/legal/dmca/12",
		nav: null,
		title: "DMCA Notices — Anthers Admin",
		heading: "Notice #12",
		content: "E2E Complainant",
	},
	{
		path: "/moderation/people/7102",
		nav: null,
		title: "People — Anthers Admin",
		heading: "E2E Report Subject",
		content: "They keep messaging people who asked them to stop.",
	},
];

const NOW = "2026-12-03T12:00:00.000Z";
const CREATED_AT = "2026-11-30T12:00:00.000Z";
const MONTHS = [
	"January",
	"February",
	"March",
	"April",
	"May",
	"June",
	"July",
	"August",
	"September",
	"October",
	"November",
	"December",
];

/** The label the worksheet API returns for a period key, mirrored so the mock is a real answer. */
function periodLabel(key: string): string {
	const month = /^(\d{4})-(\d{2})$/.exec(key);
	if (month) return `${MONTHS[Number(month[2]) - 1]} ${month[1]}`;
	const quarter = /^(\d{4})-Q([1-4])$/.exec(key);
	if (quarter) return `Q${quarter[2]} ${quarter[1]}`;
	return key;
}

/** The period's own [start, end) in UTC, as the API cuts it. */
function periodBounds(key: string): {
	kind: "month" | "quarter" | "year";
	start: string;
	end: string;
} {
	const month = /^(\d{4})-(\d{2})$/.exec(key);
	if (month) {
		const year = Number(month[1]);
		const m = Number(month[2]);
		return {
			kind: "month",
			start: new Date(Date.UTC(year, m - 1, 1)).toISOString(),
			end: new Date(Date.UTC(year, m, 1)).toISOString(),
		};
	}
	const quarter = /^(\d{4})-Q([1-4])$/.exec(key);
	if (quarter) {
		const year = Number(quarter[1]);
		const startMonth = (Number(quarter[2]) - 1) * 3;
		return {
			kind: "quarter",
			start: new Date(Date.UTC(year, startMonth, 1)).toISOString(),
			end: new Date(Date.UTC(year, startMonth + 3, 1)).toISOString(),
		};
	}
	const year = Number(key);
	return {
		kind: "year",
		start: new Date(Date.UTC(year, 0, 1)).toISOString(),
		end: new Date(Date.UTC(year + 1, 0, 1)).toISOString(),
	};
}

const ACTIVITY = {
	admins: 1,
	users: { total: 12, creators: 3, new24h: 1, new7d: 4 },
	posts: { total: 5, published: 4, new24h: 0, new7d: 2 },
	comments: { new24h: 1, new7d: 3 },
	uploads: { total: 2 },
	series: Array.from({ length: 14 }, (_, index) => ({
		date: new Date(Date.UTC(2026, 10, 20 + index)).toISOString().slice(0, 10),
		signups: index === 13 ? 2 : 0,
		posts: index === 12 ? 1 : 0,
	})),
};

const TRAFFIC = {
	period: 30,
	timeseries: [],
	sources: [],
	topPaths: [],
	funnel: { landingViews: 0, signups: 0, firstSupports: 0 },
	sessionsSeen: 0,
};

const USERS = { users: [], total: 0, page: 0, pageSize: 50 };

const RIGHTS = { requests: [], open: 0, overdue: 0 };

const QUARANTINE = { findings: [], summary: { openFindings: 0, works: 0, objects: 0 } };

const ABUSE = { reports: [], summary: { open: 0, total: 0 }, limit: 200 };

const ISSUES = { reports: [], summary: { open: 0, total: 0 }, limit: 200 };

const DMCA_QUEUE = {
	items: [],
	summary: { received: 0, actioned: 0, rejected: 0, counterNoticed: 0, restored: 0, total: 0 },
	limit: 100,
};

const LEGAL_HOLDS = { holds: [] };

const MODERATION_QUEUE = {
	filter: "reported",
	items: [],
	total: 0,
	hasMore: false,
	limit: 100,
	summary: {
		openReports: 0,
		reportedSubjects: 0,
		reportedPeople: 0,
		hiddenComments: 0,
		hiddenReviews: 0,
	},
};

const RATING_APPEALS = { appeals: [], total: 0, hasMore: false, limit: 100 };

const NOT_PUBLISHED_APPEALS = { appeals: [], total: 0, hasMore: false, limit: 100 };

const PEOPLE = { people: [], total: 0, hasMore: false };

const JOBS = {
	pgboss: { available: true, queues: [], failures: [] },
	transcodes: { counts: {}, problems: [] },
};

const PRESERVATION = { works: 0, bytes: 0, monthlyCost: 0 };

const RESOURCES = {
	hasSnapshots: false,
	howToSnapshot: "Run `make resource-snapshot` on the operator machine.",
	components: [],
	spendNote: "",
};

const HEALTH = {
	state: "operational",
	components: {
		database: { state: "operational", ms: 2 },
		jobQueue: { state: "operational", ms: 3 },
	},
	queueDepths: [],
	memory: {
		rssBytes: 200 * 1024 ** 2,
		limitBytes: null,
		ratio: null,
		sampledAt: NOW,
	},
	checkedAt: NOW,
	memoryAlertRatio: 0.85,
};

const ERROR_ISSUES = {
	issues: [],
	summary: { total: 0, seenLast24h: 0, bySource: {} },
	limit: 100,
};

const STATUS_RECORD = {
	heartbeat: { state: "operational", lastReportAt: NOW },
	history: {
		windowDays: 90,
		since: null,
		components: [],
		incidents: [],
		generatedAt: NOW,
	},
};

const ATPROTO_DRIFT = {
	report: {
		generatedAt: NOW,
		counts: {
			should_not_exist: 0,
			drift: 0,
			missing: 0,
			blocked: 0,
			not_publishable: 0,
			match: 0,
			works: 0,
			posts: 0,
			projects: 0,
		},
		rows: [],
	},
};

const FAILED_MAIL = {
	readAt: NOW,
	limits: { perList: 100 },
	truncated: { failedNotes: false, refusedReceipts: false, bouncedOrWorse: false },
	failedNotes: [],
	refusedReceipts: [],
	bouncedOrWorse: [],
};

const EMAIL_LIBRARY = {
	recipient: "library@example.test",
	transport: { kind: "mail-catcher", url: "http://localhost:8025" },
	entries: [],
};

const BULK_EMAIL = {
	transport: { kind: "mail-catcher", url: "http://localhost:8025" },
	maxRecipients: 5_000,
	sampleLimit: 12,
	audiences: [
		{
			id: "every-user",
			label: "Every User",
			description: "Every verified account that is not suspended and is not pending deletion.",
			count: 12,
		},
		{
			id: "hosted-identity",
			label: "Every User with a Hosted Identity",
			description: "The accounts above whose AT Protocol identity Anthers hosts.",
			count: 10,
		},
		{
			id: "creator",
			label: "Every Creator",
			description: "The accounts above with creator standing.",
			count: 3,
		},
	],
	recent: [],
};

const ACCOUNTS = {
	accounts: [
		{
			id: 1,
			email: "fixture-admin@example.test",
			displayName: "Fixture Admin",
			isSuperAdmin: true,
			deactivatedAt: null,
			createdAt: CREATED_AT,
		},
	],
	events: [],
	eventsLimit: 50,
};

const FINANCIAL_PLAN = {
	settings: { adminBudgetShare: 0.3, freeAccessShare: 0.5, timePoolRatePerUser: 1.5 },
	phases: [
		{
			id: 1,
			phase: 1,
			label: "Launch",
			accounts: 1000,
			payingShare: 0.3,
			staff: 0,
			tooling: 0,
			services: 0,
			adminBudgetShare: null,
			freeAccessShare: null,
		},
	],
};

const BLOCKLIST = { entries: [] };

const FORECAST = {
	states: [],
	notes: ["The counts cannot say whether a state's own Department of Revenue agrees."],
	asOf: NOW,
};

const DISPUTES = {
	items: [],
	standing: { count: 0, ratio: null, openCount: 0, state: "quiet" },
};

/** A ready, stated-empty close package for the period the request names. */
function closePackageFor(key: string) {
	return {
		period: {
			key,
			label: periodLabel(key),
			cycle: `${key}-01`,
			settledAt: `${key}-01T06:00:00.000Z`,
		},
		empty: true,
		entry: { lines: [], totalDebits: "0.00", totalCredits: "0.00", balanced: true },
		readiness: {
			ready: true,
			summary:
				"Every control this package can check passes. The Stripe clearing reconciliation is still yours to do before the entry is posted.",
			blockers: [],
			manualSteps: [],
		},
		schedules: {
			invoices: {
				rows: [],
				count: 0,
				totals: {
					subtotal: "0.00",
					tax: "0.00",
					total: "0.00",
					processingFee: "0.00",
					creatorLines: "0.00",
					anthersLine: "0.00",
				},
			},
			purchases: {
				rows: [],
				count: 0,
				totals: {
					amount: "0.00",
					salesTax: "0.00",
					processingFee: "0.00",
					creatorEarnings: "0.00",
				},
			},
			settlement: { credits: [], remainder: [], refundShortfalls: [] },
		},
		controls: {
			stripeClearing: {
				monthMovement: "0.00",
				impliedBalance: "0.00",
				verifiable: false,
				state: "unverifiable",
				note: "This balance is implied by Anthers' own entries; Anthers' rows cannot verify Stripe's own reported balance.",
			},
			dueToCreators: {
				opening: "0.00",
				movement: "0.00",
				implied: "0.00",
				expected: "0.00",
				difference: "0.00",
				pass: true,
				state: "pass",
				note: "Expected is the sum of creator balances in Anthers' database.",
			},
		},
		notes: ["Nothing in this package writes to the books through any API, deliberately."],
	};
}

/** An empty worksheet for the period the request names. */
function worksheetFor(key: string) {
	return {
		period: { ...periodBounds(key), key, label: periodLabel(key) },
		empty: true,
		totals: {
			taxCollected: "0.00",
			taxableSales: "0.00",
			purchaseTax: "0.00",
			purchaseTaxable: "0.00",
			purchaseCount: 0,
			invoiceTax: "0.00",
			invoiceTaxable: "0.00",
			invoiceCount: 0,
		},
		byState: [],
		byCity: [],
		directFileCities: [],
		notes: [
			"Refunded charges are excluded: their tax was returned to the buyer along with the sale.",
		],
	};
}

const RECURRING = {
	obligations: [],
	settings: {
		salesTax: {
			period: "quarter",
			effectiveFrom: "2026-01-01T00:00:00.000Z",
			confirmedAt: null,
			confirmedBy: null,
			nextEffectiveFrom: "2027-01-01T00:00:00.000Z",
		},
	},
	notes: ["The ledger records what was filed; it cannot say whether a return was accepted."],
};

const DMCA_NOTICE = {
	notice: {
		id: 12,
		workId: 9001,
		workTitle: "E2E Notice Work",
		complainantName: "E2E Complainant",
		complainantEmail: "complainant@example.test",
		complainantAddress: "1 Example Street, Denver, CO",
		complainantPhone: null,
		copyrightedWorkDescription: "An E2E novel.",
		infringingMaterialDescription: "A copy of it, at an E2E address.",
		goodFaithStatement: "I believe this use is not authorized.",
		authorizationStatement: "I am authorized to act for the owner.",
		fairUseConsidered: true,
		attestationTextSnapshot: "I attest under penalty of perjury to the statements above.",
		status: "received",
		receivedAt: CREATED_AT,
		actionedAt: null,
		rejectedAt: null,
		complainantNotifiedAt: null,
		counterNotice: null,
		counterNoticeFiledAt: null,
		counterNoticeForwardedAt: null,
		restoreNoEarlierThan: null,
		suitFiledAt: null,
		counterNoticeDueBy: null,
		finalizedAt: null,
		finalizedReason: "",
		buyersRefunded: 0,
		note: "",
		redactedAt: null,
	},
	workTitle: "E2E Notice Work",
	workSlug: "e2e-notice-work",
	workPublicId: 9001,
	copyWindowIfSentNow: null,
};

const PERSON = {
	person: {
		id: 7102,
		handle: "e2e_report_subject",
		displayName: "E2E Report Subject",
		bio: null,
		creatorMode: false,
		isCreator: false,
		suspendedAt: null,
		suspendedUntil: null,
		openReports: 1,
		totalReports: 1,
		reasons: ["harassment"],
	},
	actions: [],
	reports: [
		{
			id: 9001,
			reason: "harassment",
			details: "They keep messaging people who asked them to stop.",
			createdAt: CREATED_AT,
			redactedAt: null,
			reporter: "e2e_reporter",
		},
	],
	payout: null,
};

/** The keys a screen's read can be answered by, resolved from what the browser asked for. */
export type AdminReadKey =
	| "activity"
	| "traffic"
	| "users"
	| "rights"
	| "quarantine"
	| "abuseReports"
	| "dmcaQueue"
	| "dmcaNotice"
	| "deadlines"
	| "legalHolds"
	| "moderationQueue"
	| "blocklist"
	| "ratingAppeals"
	| "notPublishedAppeals"
	| "people"
	| "person"
	| "jobs"
	| "preservation"
	| "resources"
	| "health"
	| "errorIssues"
	| "statusRecord"
	| "atprotoDrift"
	| "failedMail"
	| "emailLibrary"
	| "bulkEmail"
	| "issues"
	| "financialPlan"
	| "accounts"
	| "worksheet"
	| "forecast"
	| "closePeriods"
	| "closePackage"
	| "recurring"
	| "disputes";

export type AdminReadValue = unknown | ((route: Route, url: URL) => Promise<void> | void);

export type AdminReadOverrides = Partial<Record<AdminReadKey, AdminReadValue>>;

/** What a walk's requests did, so a screen that starts reading elsewhere is named. */
export interface AdminReadCapture {
	/** Every admin read the page made, path and query, in order. */
	requests: string[];
	/** Paths this module had no fixture for; the route was answered with a visible 500. */
	unexpected: string[];
}

/** The fixture key for one admin URL, or null when it is not a domain read this file stubs. */
function keyFor(url: URL): AdminReadKey | null {
	const path = url.pathname;
	if (path === "/api/admin/activity") return "activity";
	if (path === "/api/admin/traffic") return "traffic";
	if (path === "/api/admin/users") return "users";
	if (path === "/api/admin/rights-requests") return "rights";
	if (path === "/api/admin/quarantine") return "quarantine";
	if (path === "/api/admin/abuse-reports") return "abuseReports";
	if (path === "/api/admin/dmca") return "dmcaQueue";
	if (/^\/api\/admin\/dmca\/\d+$/.test(path)) return "dmcaNotice";
	if (path === "/api/admin/deadlines") return "deadlines";
	if (path === "/api/admin/legal-holds") return "legalHolds";
	if (path === "/api/admin/moderation") return "moderationQueue";
	if (path === "/api/admin/noun-blocklist") return "blocklist";
	if (path === "/api/admin/rating-appeals") return "ratingAppeals";
	if (path === "/api/admin/not-published-appeals") return "notPublishedAppeals";
	if (path === "/api/admin/people") return "people";
	if (/^\/api\/admin\/people\/\d+$/.test(path)) return "person";
	if (path === "/api/admin/jobs") return "jobs";
	if (path === "/api/admin/preservation") return "preservation";
	if (path === "/api/admin/infrastructure/resources") return "resources";
	if (path === "/api/admin/infrastructure/health") return "health";
	if (path === "/api/admin/infrastructure/errors") return "errorIssues";
	if (path === "/api/admin/infrastructure/status") return "statusRecord";
	if (path === "/api/admin/atproto/drift") return "atprotoDrift";
	if (path === "/api/admin/failed-mail") return "failedMail";
	if (path === "/api/admin/email-library") return "emailLibrary";
	if (path === "/api/admin/bulk-email") return "bulkEmail";
	if (path === "/api/admin/issue-reports") return "issues";
	if (path === "/api/admin/financial-plan") return "financialPlan";
	if (path === "/api/admin/accounts") return "accounts";
	if (path === "/api/admin/books/sales-tax-worksheet") return "worksheet";
	if (path === "/api/admin/books/sales-tax-forecast") return "forecast";
	if (path === "/api/admin/books/close-package/periods") return "closePeriods";
	if (path === "/api/admin/books/close-package") return "closePackage";
	if (path === "/api/admin/recurring") return "recurring";
	if (path === "/api/admin/disputes") return "disputes";
	return null;
}

/** The fixture for a key that depends on the request's own question. */
function defaultFor(key: AdminReadKey, url: URL): AdminReadValue {
	switch (key) {
		case "moderationQueue":
			return { ...MODERATION_QUEUE, filter: url.searchParams.get("filter") ?? "reported" };
		case "abuseReports":
			return ABUSE;
		case "issues":
			return ISSUES;
		case "worksheet":
			return worksheetFor(url.searchParams.get("period") ?? "2026-12");
		case "closePackage":
			return closePackageFor(url.searchParams.get("period") ?? "2026-10");
		case "closePeriods":
			return { periods: [] };
		case "activity":
			return ACTIVITY;
		case "traffic":
			return TRAFFIC;
		case "users":
			return USERS;
		case "rights":
			return RIGHTS;
		case "quarantine":
			return QUARANTINE;
		case "dmcaQueue":
			return DMCA_QUEUE;
		case "dmcaNotice":
			return DMCA_NOTICE;
		case "deadlines":
			return { deadlines: [], deferred: [] };
		case "legalHolds":
			return LEGAL_HOLDS;
		case "blocklist":
			return BLOCKLIST;
		case "ratingAppeals":
			return RATING_APPEALS;
		case "notPublishedAppeals":
			return NOT_PUBLISHED_APPEALS;
		case "people":
			return PEOPLE;
		case "person":
			return PERSON;
		case "jobs":
			return JOBS;
		case "preservation":
			return PRESERVATION;
		case "resources":
			return RESOURCES;
		case "health":
			return HEALTH;
		case "errorIssues":
			return ERROR_ISSUES;
		case "statusRecord":
			return STATUS_RECORD;
		case "atprotoDrift":
			return ATPROTO_DRIFT;
		case "failedMail":
			return FAILED_MAIL;
		case "emailLibrary":
			return EMAIL_LIBRARY;
		case "bulkEmail":
			return BULK_EMAIL;
		case "financialPlan":
			return FINANCIAL_PLAN;
		case "accounts":
			return ACCOUNTS;
		case "forecast":
			return FORECAST;
		case "recurring":
			return RECURRING;
		case "disputes":
			return DISPUTES;
	}
}

/**
 * Answer every domain read an admin screen makes, and record what it asked for.
 *
 * The session and sign-in calls are left alone: the real ceremony is the point of the walk,
 * and `/api/admin/auth/me` is how the shell learns who is signed in. Everything else under
 * `/api/admin/` is this file's to answer. An overridden value may be a payload or a handler;
 * the handler owns `route`, which is how a spec holds a response open, aborts it, or answers
 * differently on a retry.
 */
export async function installAdminReads(
	page: Page,
	overrides: AdminReadOverrides = {},
): Promise<AdminReadCapture> {
	const capture: AdminReadCapture = { requests: [], unexpected: [] };
	await page.route(
		(url) => url.pathname.startsWith("/api/admin/") && !url.pathname.startsWith("/api/admin/auth/"),
		async (route) => {
			const url = new URL(route.request().url());
			capture.requests.push(`${url.pathname}${url.search}`);
			const key = keyFor(url);
			if (key === null) {
				capture.unexpected.push(`${url.pathname}${url.search}`);
				await route.fulfill({
					status: 500,
					json: { error: `No admin read fixture for ${url.pathname}${url.search}` },
				});
				return;
			}
			const value = key in overrides ? overrides[key] : defaultFor(key, url);
			if (typeof value === "function") {
				await (value as (route: Route, url: URL) => Promise<void> | void)(route, url);
				return;
			}
			await route.fulfill({ json: value });
		},
	);
	return capture;
}
