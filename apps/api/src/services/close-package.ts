// SPDX-License-Identifier: Apache-2.0
/**
 * The monthly close package — the Books section's third tool, and the reason the subledger
 * exists (the bookkeeping decision, 2026-09-15, reversed to Wave 2026-10-04): Anthers' own
 * database is the subledger, the books in Wave are the general ledger, and what passes between
 * them each month is one summary journal entry plus the schedules that tie every figure back
 * to the invoices, purchases, settlements and refunds that produced it. Nothing here writes to
 * any bookkeeping system through an API — the export is a CSV a person posts by hand,
 * deliberately.
 *
 * 🚨 **The defect this package exists to prevent, in the decision's own terms:** booking
 * creators' money as Anthers' own revenue or spending. Creator-directed support and Work
 * purchases are a liability to the creator and never touch the profit and loss; Badge money
 * is program-service revenue; Time Pool distributions are a program-service expense. The
 * account names come from Wave's chart of accounts, held in `CLOSE_ACCOUNTS` below.
 *
 * ⚠️ **A sibling of `books.ts` rather than an extension of it.** The worksheet and the
 * forecast are about tax exposure; this is the books themselves, and its docblock carries
 * the judgment calls the decision's entry table does not name. `rowsOf` is shared.
 *
 * The judgment calls, each made because the decision's table names the accounts but not the
 * arithmetic:
 *
 * 1. **A purchase never moves Due to creators.** The completion transfer sent the creator's
 *    share straight to the creator's own Stripe balance, where it is already theirs — Anthers
 *    never held it beyond the seconds between the charge and the transfer, so no liability
 *    arises. The purchase debits Stripe Clearing for Anthers'
 *    share only (the tax plus the fee figures the row recorded — `amount − creator_earnings`
 *    is the platform side of the price), and the fee is CREDITED against Payment Processing
 *    Fees rather than debited: creators bear card processing at cost, so the profit and
 *    loss carries only Anthers' own processing, never a creator's. The Due to Creators
 *    control confirms the treatment — purchases write no `creator_credits` rows, and the
 *    liability ties to those rows alone.
 *    ⚠️ This is the one place this module departs from the decision's entry table, which
 *    lists "due to creators" in a purchase's credit column. Taken literally that cell does
 *    not balance against the table's own debit ("Stripe clearing, Anthers' share only" —
 *    the platform side of the price plus tax — versus a credit of the creator's whole
 *    share), and booking it would make the reconciliation control disagree with the
 *    `creator_credits` rows permanently. The departure is recorded in the task note.
 *
 * 2. **The settlement bridges gross to net through the processing expense account.** The
 *    invoice event credits Due to Creators – Unsettled Support with the creator lines gross;
 *    settlement credits Due to Creators net of the creator-borne share of card processing,
 *    which is how `settle-cycle` writes `creator_credits`. The difference is credited back
 *    to Payment Processing Fees, so Anthers' processing expense ends at its own share of
 *    the fee and a creator's share never inflates it.
 *
 * 3. **The charitable ledger draws no journal line.** Badge Revenue already books the
 *    supporter's whole Anthers line and the Time Pool expense debits against it, so a
 *    remainder line would double-count; the `charitable_ledger` movements are carried in the
 *    settlement schedule as supporting detail instead. The Anthers-funded free Time Pool —
 *    a free account's pool, Anthers' own money spent on their behalf — is a genuine
 *    program-service expense against that same revenue, booked on its own line so the two
 *    fundings never blur.
 *
 * 4. **Paused renewals are held, not booked.** A paused renewal was charged on the card but
 *    credits nobody while the suspension stands, and `resumePausedRenewals` re-keys it to
 *    `paid` at reinstatement — booking it here would leave its relief stranded in whatever
 *    month this package closed. It appears in the invoice schedule, and the tax worksheet
 *    counts its tax; a note says the books wait for the re-key.
 *
 * 5. **The clearing control is entry-implied and cannot be verified from these rows.**
 *    Anthers records nothing about what Stripe's dashboard reports, so the package states
 *    the balance its own lines imply and the operator reconciles against Stripe's number by
 *    hand. The implied figure debits the platform side of each purchase gross of the fee
 *    Stripe deducts from the platform balance, so it runs above the dashboard by the
 *    accumulated purchase-side fee figures — the first live reconciliation will size that
 *    gap, and the note says so rather than hiding it. 🚨 **The control's state is
 *    `unverifiable` and never `pass`:** a balanced entry proves the lines balance against
 *    each other and says nothing about Stripe's balance, which is the false green the
 *    screen used to show.
 *
 * 6. **The Due to Creators control compares the entries against the `creator_credits`
 *    rows for every issuer except Anthers' own account, through the month being closed.** The
 *    schema's definition of a creator's balance is credits not yet transferred, and no
 *    transfer job exists, so today that is every row. Two exclusions keep the control honest:
 *    Anthers' own account's balance is Anthers' own money rather than a liability, and a later
 *    cycle's credits are a different month's liability rather than a discrepancy here.
 *
 * 7. **The Badge cart rail is a third money path, and it splits by issuer.** `badge_charges`
 *    arrived on 2026-10-15, after this package was first built, and a Badge bought through
 *    the cart is not an invoice. The rail is read beside the invoices: Anthers' own rungs book
 *    Badge Revenue with the card fee as Anthers' own cost, and every other issuer goes through
 *    the two liability accounts with the fee credited back at settlement. The same split
 *    applies to invoice lines directed at Anthers' own account, which stay in the residual
 *    (`anthersOf`) rather than becoming a liability.
 *
 * ⚠️ **Read-only.** Nothing here writes; the rows it reads are written by the checkout
 * webhook (`purchases`), `services/invoices.ts` (`invoices`), `jobs/settle-cycle.ts`
 * (`creator_credits`, `settlement_months`, `charitable_ledger`) and `services/refunds.ts`, and
 * reaching around them is the bug the one-writer rule names.
 */

import { db } from "@anthers/db/client";
import { badgeCharges, charitableLedger, invoiceLines } from "@anthers/db/schema";
import Decimal from "decimal.js";
import { inArray, sql } from "drizzle-orm";
import { anthersUserId } from "./anthers-badges.js";
import { parseFilingPeriod, rowsOf } from "./books.js";

const CENTS = (d: Decimal) => d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
const D = (v: unknown) => new Decimal(v == null || v === "" ? 0 : (v as string));
const money = (d: Decimal) => CENTS(d).toFixed(2);
const ZERO = new Decimal(0);

/**
 * The account names in Wave's chart of accounts, transcribed exactly from the internal
 * wiki's *Chart of Accounts* (`Internal Wiki/10-19 Governance & Records/23 - Chart of Accounts.md`).
 *
 * 🚨 **A line cannot post to an account that does not exist**, so these strings are the
 * contract between this package and the books. They live in one map so the export and the
 * chart cannot drift, and a rename is an edit here and in the wiki document together.
 * Dispute fees have no account of their own: they are Stripe charges and belong in
 * Payment Processing Fees alongside Tax, Billing and payout fees.
 */
export const CLOSE_ACCOUNTS = {
	stripeClearing: "Stripe Clearing",
	salesTaxPayable: "Sales Tax Payable",
	dueToCreators: "Due to Creators",
	unsettledSupport: "Due to Creators – Unsettled Support",
	badgeRevenue: "Badge Revenue",
	paymentProcessingFees: "Payment Processing Fees",
	timePoolDistributions: "Time Pool Distributions",
	operatingBank: "Anthers Checking - 9508",
} as const;

/** One journal line, as a person checks it and as the CSV export carries it. */
export interface ClosePackageLine {
	/** The event that produced the line, transcribed from the decision's entry table. */
	event: string;
	/** The decision's account name, transcribed exactly. */
	account: string;
	debit: string;
	credit: string;
	memo: string;
	/** What separates genuinely different money under the same event and account. */
	key?: string;
	/** An event with no supporting rows yet — shown at zero, never invented, never exported. */
	unbuilt?: boolean;
}

export interface InvoiceScheduleRow {
	id: number;
	stripeInvoiceId: string;
	status: string;
	subtotal: string;
	tax: string;
	total: string;
	processingFee: string;
	discount: string;
	/** The creator-directed lines, gross. */
	creatorLines: string;
	/** The Badge (Anthers) line, as the residual of the subtotal. */
	anthersLine: string;
	settled: boolean;
	paidAt: string | null;
}

export interface PurchaseScheduleRow {
	id: number;
	type: string;
	amount: string;
	salesTax: string;
	processingFee: string;
	creatorEarnings: string;
	status: string;
	createdAt: string;
	refundedAt: string | null;
}

/** Settlement's credits for the month, grouped the way the books read them. */
export interface CreditGroupRow {
	kind: string;
	fundedBy: string;
	count: number;
	total: string;
}

/** A `charitable_ledger` movement — supporting detail for the schedules, never a journal line. */
export interface LedgerRow {
	id: number;
	amount: string;
	description: string;
	createdAt: string;
}

export interface ClosePackage {
	period: { key: string; label: string; cycle: string; settledAt: string };
	/** True when the settled month holds no charge, no settlement and no purchase at all. */
	empty: boolean;
	entry: {
		lines: ClosePackageLine[];
		totalDebits: string;
		totalCredits: string;
		balanced: boolean;
	};
	/**
	 * The one verdict an operator acts on: whether every control this package can check has
	 * passed. `ready` still requires the manual Stripe reconciliation in `manualSteps` — the
	 * package cannot verify Stripe's own balance — so it never means "posted" or "verified".
	 */
	readiness: {
		ready: boolean;
		summary: string;
		blockers: string[];
		manualSteps: string[];
	};
	schedules: {
		invoices: {
			rows: InvoiceScheduleRow[];
			count: number;
			totals: {
				subtotal: string;
				tax: string;
				total: string;
				processingFee: string;
				creatorLines: string;
				anthersLine: string;
			};
		};
		purchases: {
			rows: PurchaseScheduleRow[];
			count: number;
			totals: {
				amount: string;
				salesTax: string;
				processingFee: string;
				creatorEarnings: string;
			};
		};
		/** The Badge cart rail's completed charges, with the issuer split that decides revenue against liability. */
		badgeCharges: {
			rows: {
				id: number;
				badgeLabel: string | null;
				issuer: "anthers" | "creator";
				chargedAmount: string;
				salesTax: string;
				processingFee: string;
				createdAt: string;
			}[];
			count: number;
			totals: {
				chargedAmount: string;
				salesTax: string;
				processingFee: string;
				anthersLine: string;
				creatorLines: string;
			};
		};
		settlement: {
			credits: CreditGroupRow[];
			remainder: LedgerRow[];
			refundShortfalls: LedgerRow[];
		};
	};
	controls: {
		stripeClearing: {
			monthMovement: string;
			/** Everything the recorded rows imply, from the first row through this period. */
			impliedBalance: string;
			/** Always false: Anthers' rows cannot verify Stripe's own reported balance. */
			verifiable: boolean;
			/** Always `unverifiable` — a balanced entry is not a Stripe reconciliation. */
			state: "unverifiable";
			note: string;
		};
		dueToCreators: {
			opening: string;
			movement: string;
			implied: string;
			/** The sum of creator balances in Anthers' database — every `creator_credits` row. */
			expected: string;
			difference: string;
			pass: boolean;
			state: "pass" | "fail";
			note: string;
		};
	};
	notes: string[];
}

export type ClosePackageResult =
	| { ok: true; package: ClosePackage }
	| { ok: false; code: "bad_period" | "not_settled"; error: string };

/** One month the settlement run has marked, as the period picker lists it. */
export interface SettledClosePeriod {
	/** `2026-11`, the same key `closePackage` accepts. */
	key: string;
	label: string;
	settledAt: string;
}

/** The events the decision's table names whose builds do not exist yet, with the why. */
const UNBUILT_EVENTS: { event: string; account: string; memo: string }[] = [
	{
		event: "A transfer reaches a creator's balance, 14 days later",
		account: CLOSE_ACCOUNTS.dueToCreators,
		memo: "No transfer job exists yet — nothing records a transfer — so this line stays zero until the 2026-09-14 collect-and-pay-out decision's transfer build lands.",
	},
	{
		event: "Stripe's payout fees are recharged to a creator",
		account: CLOSE_ACCOUNTS.stripeClearing,
		memo: "No recharge path exists yet, so this line stays zero until the payout-fee recharge is built.",
	},
	{
		event: "A refund or chargeback",
		account: CLOSE_ACCOUNTS.paymentProcessingFees,
		memo: "Refunds are recorded, but no dispute webhook exists — there are no dispute rows and no dispute fees anywhere in Anthers' database — so the dispute half of this line stays zero. Dispute fees book to Payment Processing Fees alongside every other Stripe charge.",
	},
	{
		event: "Stripe pays out to the operating bank",
		account: CLOSE_ACCOUNTS.operatingBank,
		memo: "Anthers' rows record nothing about Stripe's payouts to the bank, so this line stays zero; the payout is what the operator sees on Stripe's dashboard when reconciling the clearing control.",
	},
];

/** What the package always says, carried to the screen verbatim like the worksheet's notes. */
const BOUNDARY_NOTES = [
	"Creator-directed support and Work purchases are a liability to the creator and never touch the profit and loss; Badge money is program-service revenue; Time Pool distributions are a program-service expense.",
	"Anthers' own account issues its ladder like any other issuer, and its Badge is program-service revenue rather than a liability: Due to Creators excludes Anthers' own balance, and the card fee on Anthers' own Badge is Anthers' own cost.",
	"The 14-day transfer to a creator's balance, the payout-fee recharge and chargeback handling are not built yet, from the 2026-09-14 decision on collecting and paying out — those lines are shown at zero and the omission closes when those jobs land.",
	"Paused renewals were charged on the card but credit nobody while the suspension stands; they enter the books when reinstatement re-keys them to paid, so their tax appears on the sales-tax worksheet before it appears here.",
	"An account name must already exist in the books' chart of accounts in Wave before the line is posted — Wave cannot create it from an import.",
	"Nothing in this package writes to the books in Wave through any API, deliberately: the export is a CSV a person posts by hand (Accounting → Transactions → Add journal entry).",
] as const;

/**
 * The months that have settled, newest first — what the close package's period picker offers.
 *
 * The screen needs this because an unsettled month is refused by design, and a refusal is only
 * useful when the operator can see which month to open instead. `settlement_months` is the
 * explicit state the refusal reads, so this list and the refusal cannot disagree.
 */
export async function settledClosePeriods(limit = 36): Promise<SettledClosePeriod[]> {
	const rows = rowsOf<{ billing_cycle: string; settled_at: string }>(
		await db.execute(sql`
			SELECT billing_cycle, settled_at
			FROM settlement_months
			ORDER BY billing_cycle DESC
			LIMIT ${limit}
		`),
	);
	const out: SettledClosePeriod[] = [];
	for (const row of rows) {
		const key = row.billing_cycle.slice(0, 7);
		const period = parseFilingPeriod(key);
		if (period?.kind !== "month") continue;
		out.push({
			key,
			label: period.label,
			settledAt: new Date(row.settled_at).toISOString(),
		});
	}
	return out;
}

/**
 * Assemble the close package for one settled month, named as `2026-09`. A month that has not
 * settled is refused rather than estimated, because `settlement_months` is the explicit
 * state the 2026-09-14 decision settled on and an estimated close would state creator
 * balances the settlement run has not written. The refusal's recovery is
 * `settledClosePeriods`: the screen lists the months that will answer.
 */
export async function closePackage(rawPeriod: string): Promise<ClosePackageResult> {
	const period = parseFilingPeriod(rawPeriod);
	if (!period?.kind || period.kind !== "month") {
		return {
			ok: false,
			code: "bad_period",
			error:
				"Name the close period as a month (2026-09) — the package closes one settled month at a time.",
		};
	}

	const cycle = `${period.start.getUTCFullYear()}-${String(period.start.getUTCMonth() + 1).padStart(2, "0")}-01`;
	const start = period.start.toISOString();
	const end = period.end.toISOString();
	// Anthers' own issuer is revenue, never a liability: the Anthers account issues its ladder
	// like any other issuer and settlement credits it like any other, so every split below
	// turns on this one id. Identified by its handle, as everywhere else in the codebase.
	const platformId = await anthersUserId();

	const [marker] = rowsOf<{ settled_at: string }>(
		await db.execute(sql`
			SELECT settled_at FROM settlement_months WHERE billing_cycle = ${cycle} LIMIT 1
		`),
	);
	if (!marker) {
		return {
			ok: false,
			code: "not_settled",
			error: `${period.label} has not settled yet. Settlement runs on the 2nd after a month ends, and the close package refuses to estimate an unsettled month.`,
		};
	}
	const settledAt = new Date(marker.settled_at).toISOString();

	// ── The rows ───────────────────────────────────────────────────────────────────
	// Every money event is keyed to the month it belongs to: invoices and settlement by
	// `billing_cycle` (the month the invoice PAYS FOR — the worksheet's own rule), purchases
	// by `created_at`, purchase refunds by `refunded_at` (a refund reverses money in the
	// month it returns it, which is not always the month of the sale).
	const invoiceRows = rowsOf<{
		id: number;
		stripe_id: string;
		status: string;
		subtotal: string;
		tax: string;
		total: string;
		processing_fee: string;
		discount: string;
		settled_at: string | null;
		paid_at: string | null;
	}>(
		await db.execute(sql`
			SELECT
				id,
				stripe_invoice_id AS stripe_id,
				status,
				subtotal,
				tax,
				total,
				processing_fee,
				discount,
				settled_at,
				paid_at
			FROM invoices
			WHERE billing_cycle = ${cycle}
				AND status IN ('paid', 'paused', 'refunded', 'disputed')
			ORDER BY id
		`),
	);

	const lineRows = invoiceRows.length
		? await db
				.select({
					invoiceId: invoiceLines.invoiceId,
					creatorId: invoiceLines.creatorId,
					amount: invoiceLines.amount,
				})
				.from(invoiceLines)
				.where(
					inArray(
						invoiceLines.invoiceId,
						invoiceRows.map((r) => r.id),
					),
				)
		: [];

	// Per invoice: the creator-directed lines gross, and the Badge line as the residual of
	// the subtotal — the Anthers line is whatever the charge was not directed at, which is
	// how `recordPaidInvoice` splits it and what makes the entry balance by construction.
	const creatorByInvoice = new Map<number, Decimal>();
	for (const line of lineRows) {
		// A line directed at Anthers' own account is Anthers' own revenue, so it stays in
		// the residual (`anthersOf`) rather than becoming a liability to a creator.
		if (line.creatorId == null || line.creatorId === platformId) continue;
		creatorByInvoice.set(
			line.invoiceId,
			(creatorByInvoice.get(line.invoiceId) ?? ZERO).plus(D(line.amount)),
		);
	}
	const creatorOf = (id: number) => creatorByInvoice.get(id) ?? ZERO;
	const anthersOf = (row: (typeof invoiceRows)[number]) => D(row.subtotal).minus(creatorOf(row.id));

	// The purchases charged in the month — `completed`, plus `refunded` rows whose charge
	// happened in this month (their refund is a separate event below, so the pair nets).
	const purchaseRows = rowsOf<{
		id: number;
		type: string;
		amount: string;
		sales_tax: string;
		processing_fee: string;
		creator_earnings: string;
		status: string;
		created_at: string;
	}>(
		await db.execute(sql`
			SELECT
				id, type, amount, sales_tax, processing_fee,
				creator_earnings, status, created_at
			FROM purchases
			WHERE status IN ('completed', 'refunded')
				AND created_at >= ${start}::timestamptz
				AND created_at < ${end}::timestamptz
			ORDER BY id
		`),
	);

	const refundedPurchases = rowsOf<{
		id: number;
		sales_tax: string;
		processing_fee: string;
		downloaded_at: string | null;
		refunded_at: string | null;
	}>(
		await db.execute(sql`
			SELECT id, sales_tax, processing_fee, downloaded_at, refunded_at
			FROM purchases
			WHERE status = 'refunded'
				AND refunded_at >= ${start}::timestamptz
				AND refunded_at < ${end}::timestamptz
			ORDER BY id
		`),
	);

	const creditGroups = rowsOf<{
		kind: string;
		funded_by: string;
		n: number;
		total: string;
	}>(
		await db.execute(sql`
			SELECT
				kind,
				funded_by,
				count(*)::int AS n,
				COALESCE(sum(amount), 0)::numeric(14, 2)::text AS total
			FROM creator_credits
			WHERE billing_cycle = ${cycle}
			GROUP BY kind, funded_by
			ORDER BY kind, funded_by
		`),
	);

	// ── The Badge cart rail (added 2026-10-15, after this package was first built) ────
	// A Badge bought through the cart is not an invoice: `badge_charges` carries it, one row
	// per line, with the line's pinned fee share and tax share. Only `completed` rows are
	// money; a pending checkout was never charged. Split by issuer, because Anthers' own
	// rungs are program-service revenue and every other issuer's are a liability.
	const badgeRows = rowsOf<{
		id: number;
		creator_id: number | null;
		badge_label: string | null;
		charged_amount: string;
		sales_tax: string;
		processing_fee: string;
		created_at: string;
	}>(
		await db.execute(sql`
			SELECT id, creator_id, badge_label, charged_amount, sales_tax, processing_fee, created_at
			FROM badge_charges
			WHERE billing_cycle = ${cycle} AND status = 'completed'
			ORDER BY id
		`),
	);
	const anthersBadges = badgeRows.filter((r) => r.creator_id === platformId);
	const creatorBadges = badgeRows.filter((r) => r.creator_id !== platformId);
	const sumBadge = (rows: typeof badgeRows, column: "charged_amount" | "sales_tax" | "processing_fee") =>
		rows.reduce((s, r) => s.plus(D(r[column])), ZERO);

	// The settlement's support credits, split the same way: Anthers' own account's credit is
	// its own money rather than a liability, so only the other issuers' credits count here.
	const [supportTotals] = rowsOf<{ creators: string; anthers: string }>(
		await db.execute(sql`
			SELECT
				COALESCE(sum(amount) FILTER (WHERE creator_id <> ${platformId}), 0)::numeric(14, 2)::text AS creators,
				COALESCE(sum(amount) FILTER (WHERE creator_id = ${platformId}), 0)::numeric(14, 2)::text AS anthers
			FROM creator_credits
			WHERE billing_cycle = ${cycle} AND kind = 'support'
		`),
	);

	// The Due-to-creators control's ledger side: every credit owed to a creator, cut by where
	// its cycle sits against the month being closed. Anthers' own account is excluded
	// throughout: its balance is Anthers' own money, not a liability to a third party.
	const [creditTotals] = rowsOf<{
		before: string;
		during: string;
		after: string;
		all: string;
	}>(
		await db.execute(sql`
			SELECT
				COALESCE(sum(amount) FILTER (WHERE billing_cycle < ${cycle} AND creator_id <> ${platformId}), 0)::numeric(14, 2)::text AS before,
				COALESCE(sum(amount) FILTER (WHERE billing_cycle = ${cycle} AND creator_id <> ${platformId}), 0)::numeric(14, 2)::text AS during,
				COALESCE(sum(amount) FILTER (WHERE billing_cycle > ${cycle} AND creator_id <> ${platformId}), 0)::numeric(14, 2)::text AS after,
				COALESCE(sum(amount) FILTER (WHERE creator_id <> ${platformId}), 0)::numeric(14, 2)::text AS all
			FROM creator_credits
		`),
	);

	// The charitable ledger for the month: settlement's remainder rows carry the
	// `[settle u<id> <cycle>]` marker, and refund shortfalls point at the refunded purchases.
	const remainderRows = rowsOf<{
		id: number;
		amount: string;
		description: string;
		created_at: string;
	}>(
		await db.execute(sql`
			SELECT id, amount, description, created_at
			FROM charitable_ledger
			WHERE description LIKE ${`[settle u% ${cycle}] %`}
			ORDER BY id
		`),
	);
	const shortfallRows = refundedPurchases.length
		? await db
				.select({
					id: charitableLedger.id,
					amount: charitableLedger.amount,
					description: charitableLedger.description,
					createdAt: charitableLedger.createdAt,
				})
				.from(charitableLedger)
				.where(
					inArray(
						charitableLedger.purchaseId,
						refundedPurchases.map((r) => r.id),
					),
				)
		: [];

	// The clearing balance every recorded row implies, from the first row through this
	// period — the books start empty, so the whole database is the ledger's history.
	const [invoiceImplied] = rowsOf<{ implied: string }>(
		await db.execute(sql`
			SELECT COALESCE(sum(CASE
				WHEN status = 'paid' THEN total - processing_fee
				-- A refunded or disputed renewal was paid before its money went back, so its
				-- whole life nets to minus the fee Stripe kept — the arrival and the return.
				WHEN status IN ('refunded', 'disputed') THEN -processing_fee
				ELSE 0
			END), 0)::numeric(14, 2)::text AS implied
			FROM invoices
			WHERE billing_cycle <= ${cycle}
		`),
	);
	const [purchaseImplied] = rowsOf<{ implied: string }>(
		await db.execute(sql`
			SELECT COALESCE(sum(CASE
				WHEN status = 'completed' THEN sales_tax + processing_fee
				WHEN status = 'refunded' THEN 0
				ELSE 0
			END), 0)::numeric(14, 2)::text AS implied
			FROM purchases
			WHERE (status IN ('completed', 'refunded') AND created_at < ${end}::timestamptz)
				OR (status = 'refunded' AND refunded_at < ${end}::timestamptz)
		`),
	);
	// The Badge rail's contribution to the clearing balance: what each completed charge
	// actually settled for, gross of the tax it carried and net of the card fee.
	const [badgeImplied] = rowsOf<{ implied: string }>(
		await db.execute(sql`
			SELECT COALESCE(sum(charged_amount + sales_tax - processing_fee), 0)::numeric(14, 2)::text AS implied
			FROM badge_charges
			WHERE billing_cycle <= ${cycle} AND status = 'completed'
		`),
	);

	// ── The entry ───────────────────────────────────────────────────────────────────
	// A refunded or disputed renewal was paid before its money went back, so it rides both
	// events and nets to the processing fee — the same keying the schedules show.
	const entryInvoices = invoiceRows.filter((r) => r.status !== "paused");
	const settledInvoices = entryInvoices.filter((r) => r.settled_at != null);
	const refundedInvoices = entryInvoices.filter(
		(r) => r.status === "refunded" || r.status === "disputed",
	);

	const lines: ClosePackageLine[] = [];
	const push = (
		event: string,
		account: string,
		side: "debit" | "credit",
		amount: Decimal,
		memo: string,
		/**
		 * What separates this line from another under the same event and account when the
		 * two are genuinely different money — the Time Pool's two fundings, whose memos
		 * name different kinds of money and must never merge into one line.
		 */
		key?: string,
	) => {
		if (amount.isZero()) return;
		lines.push({
			event,
			account,
			debit: side === "debit" ? money(amount) : "0.00",
			credit: side === "credit" ? money(amount) : "0.00",
			memo,
			key,
		});
	};

	// 1. An invoice is paid — money in, for every invoice that was charged (a refunded one
	//    was paid before its money returned, and its refund event below reverses it).
	const invNet = entryInvoices.reduce(
		(s, r) => s.plus(D(r.total).minus(D(r.processing_fee))),
		ZERO,
	);
	const invFee = entryInvoices.reduce((s, r) => s.plus(D(r.processing_fee)), ZERO);
	const invTax = entryInvoices.reduce((s, r) => s.plus(D(r.tax)), ZERO);
	const invCreator = entryInvoices.reduce((s, r) => s.plus(creatorOf(r.id)), ZERO);
	const invAnthers = entryInvoices.reduce((s, r) => s.plus(anthersOf(r)), ZERO);
	push(
		"An invoice is paid",
		CLOSE_ACCOUNTS.stripeClearing,
		"debit",
		invNet,
		`Invoices paid for ${period.label}, net of processing fees — the fee never reached the clearing balance.`,
	);
	push(
		"An invoice is paid",
		CLOSE_ACCOUNTS.paymentProcessingFees,
		"debit",
		invFee,
		"Card processing recorded on the month's paid invoices — Anthers' own charge.",
	);
	push(
		"An invoice is paid",
		CLOSE_ACCOUNTS.salesTaxPayable,
		"credit",
		invTax,
		"Sales tax collected on the month's paid invoices — the only thing added on top.",
	);
	push(
		"An invoice is paid",
		CLOSE_ACCOUNTS.unsettledSupport,
		"credit",
		invCreator,
		"The creator-directed lines, gross — held until the month settles.",
	);
	push(
		"An invoice is paid",
		CLOSE_ACCOUNTS.badgeRevenue,
		"credit",
		invAnthers,
		"The Badge (Anthers) line of the month's paid invoices — program-service revenue.",
	);

	// 1b. A Badge is charged through the cart — Anthers' own rungs as revenue, every other
	//     issuer as a liability, with the card fee following the same gross-to-net bridge.
	push(
		"The Anthers Badge is charged",
		CLOSE_ACCOUNTS.stripeClearing,
		"debit",
		sumBadge(anthersBadges, "charged_amount")
			.plus(sumBadge(anthersBadges, "sales_tax"))
			.minus(sumBadge(anthersBadges, "processing_fee")),
		"Anthers' own Badge charges, net of the card fee.",
	);
	push(
		"The Anthers Badge is charged",
		CLOSE_ACCOUNTS.paymentProcessingFees,
		"debit",
		sumBadge(anthersBadges, "processing_fee"),
		"The card fee on Anthers' own Badge, which is Anthers' own cost.",
	);
	push(
		"The Anthers Badge is charged",
		CLOSE_ACCOUNTS.salesTaxPayable,
		"credit",
		sumBadge(anthersBadges, "sales_tax"),
		"Sales tax collected on Anthers' own Badge.",
	);
	push(
		"The Anthers Badge is charged",
		CLOSE_ACCOUNTS.badgeRevenue,
		"credit",
		sumBadge(anthersBadges, "charged_amount"),
		"Anthers' own Badge, program-service revenue — never a liability to a creator.",
	);

	push(
		"A creator's Badge is charged",
		CLOSE_ACCOUNTS.stripeClearing,
		"debit",
		sumBadge(creatorBadges, "charged_amount")
			.plus(sumBadge(creatorBadges, "sales_tax"))
			.minus(sumBadge(creatorBadges, "processing_fee")),
		"Creators' Badge charges, net of the card fee.",
	);
	push(
		"A creator's Badge is charged",
		CLOSE_ACCOUNTS.paymentProcessingFees,
		"debit",
		sumBadge(creatorBadges, "processing_fee"),
		"The card fee on creators' Badges, borne by the creators and credited back at settlement.",
	);
	push(
		"A creator's Badge is charged",
		CLOSE_ACCOUNTS.salesTaxPayable,
		"credit",
		sumBadge(creatorBadges, "sales_tax"),
		"Sales tax collected on creators' Badges.",
	);
	push(
		"A creator's Badge is charged",
		CLOSE_ACCOUNTS.unsettledSupport,
		"credit",
		sumBadge(creatorBadges, "charged_amount"),
		"The creator-directed Badge charges, gross — held until the month settles.",
	);

	// 2. A month settles — the bridge from gross to net, through the expense account.
	// Only the other issuers' support credits are a liability: Anthers' own account's credit
	// is Anthers' own money, and it never reaches these lines.
	const supportCredits = D(supportTotals?.creators ?? 0);
	const settledGross = settledInvoices
		.reduce((s, r) => s.plus(creatorOf(r.id)), ZERO)
		.plus(sumBadge(creatorBadges, "charged_amount"));
	// The creator-borne share of card processing is the difference between what settlement
	// relieved and what it credited — derived from the rows, never recomputed from a rate.
	const feeShare = Decimal.max(0, settledGross.minus(supportCredits));
	push(
		"A month settles",
		CLOSE_ACCOUNTS.unsettledSupport,
		"debit",
		supportCredits.plus(feeShare),
		"The settled invoices' directed lines, relieved from the holding account.",
	);
	push(
		"A month settles",
		CLOSE_ACCOUNTS.dueToCreators,
		"credit",
		supportCredits,
		"Support credited at settlement, net of the creator-borne share of card processing.",
	);
	push(
		"A month settles",
		CLOSE_ACCOUNTS.paymentProcessingFees,
		"credit",
		feeShare,
		"The creator-borne share of card processing, credited back — creators bear it at cost, so it never touches the profit and loss.",
	);

	// 3. The Time Pool is distributed — one line per funding, because the two are different
	//    kinds of money that happen to settle identically (the schema's own ⭐ note).
	const poolSupporter = creditGroups
		.filter((g) => g.kind !== "support" && g.funded_by === "supporter")
		.reduce((s, g) => s.plus(D(g.total)), ZERO);
	const poolAnthers = creditGroups
		.filter((g) => g.kind !== "support" && g.funded_by === "anthers")
		.reduce((s, g) => s.plus(D(g.total)), ZERO);
	push(
		"The Time Pool is distributed",
		CLOSE_ACCOUNTS.timePoolDistributions,
		"debit",
		poolSupporter,
		"Time Pool and Stickers paid by time this month, from what supporters gave — a program-service expense against the Badge revenue that funded it.",
		"supporter",
	);
	push(
		"The Time Pool is distributed",
		CLOSE_ACCOUNTS.dueToCreators,
		"credit",
		poolSupporter,
		"The pool's credits at settlement, from the supporters' own money.",
		"supporter",
	);
	push(
		"The Time Pool is distributed",
		CLOSE_ACCOUNTS.timePoolDistributions,
		"debit",
		poolAnthers,
		"The free accounts' Time Pool — Anthers' own money spent on their behalf, a genuine program-service expense.",
		"anthers",
	);
	push(
		"The Time Pool is distributed",
		CLOSE_ACCOUNTS.dueToCreators,
		"credit",
		poolAnthers,
		"The free pool's credits at settlement, from Anthers' own funds.",
		"anthers",
	);

	// 4. A Work is purchased — Anthers' share only; the completion transfer sent the
	//    creator's share straight to the creator's own balance, so no liability arises.
	const purClearing = purchaseRows.reduce(
		(s, r) => s.plus(D(r.sales_tax)).plus(D(r.processing_fee)),
		ZERO,
	);
	const purTax = purchaseRows.reduce((s, r) => s.plus(D(r.sales_tax)), ZERO);
	const purFee = purchaseRows.reduce((s, r) => s.plus(D(r.processing_fee)), ZERO);
	push(
		"A Work is purchased",
		CLOSE_ACCOUNTS.stripeClearing,
		"debit",
		purClearing,
		"Purchases charged this month — Anthers' share only: the tax plus the platform side of the price. The completion transfer sent the creator's share straight to the creator's balance.",
	);
	push(
		"A Work is purchased",
		CLOSE_ACCOUNTS.salesTaxPayable,
		"credit",
		purTax,
		"Sales tax collected on purchases — Anthers is the marketplace facilitator.",
	);
	push(
		"A Work is purchased",
		CLOSE_ACCOUNTS.paymentProcessingFees,
		"credit",
		purFee,
		"Card processing on purchases, borne by the creator's share of the price — credited, never an Anthers expense.",
	);

	// 5. Purchase refunds in the month — the buyer's charge returns and the creator's
	//    transfer is clawed back in their own balance, which the books never held.
	const refPurTax = refundedPurchases.reduce((s, r) => s.plus(D(r.sales_tax)), ZERO);
	// The shortfall is the sunk processing fee — the delivery column died with the split,
	// so there is no download-conditional term to add any more (see `refundShortfall`).
	const refPurShortfall = refundedPurchases.reduce((s, r) => s.plus(D(r.processing_fee)), ZERO);
	push(
		"A refund or chargeback",
		CLOSE_ACCOUNTS.salesTaxPayable,
		"debit",
		refPurTax,
		"Tax returned with refunded purchases.",
	);
	push(
		"A refund or chargeback",
		CLOSE_ACCOUNTS.paymentProcessingFees,
		"debit",
		refPurShortfall,
		"What the refund could not recover — the sunk processing fee, absorbed by the remainder.",
	);
	push(
		"A refund or chargeback",
		CLOSE_ACCOUNTS.stripeClearing,
		"credit",
		refPurTax.plus(refPurShortfall),
		"Purchase refunds this month — the buyer's charge returned; the creator's transfer was clawed back in their own balance.",
	);

	// 6. Subscription refunds and disputes — the buyer's renewal charge returns in full,
	//    with the relief booked where the money was sitting when it returned.
	const refInvTax = refundedInvoices.reduce((s, r) => s.plus(D(r.tax)), ZERO);
	const refInvUnsettled = refundedInvoices
		.filter((r) => r.settled_at == null)
		.reduce((s, r) => s.plus(creatorOf(r.id)), ZERO);
	const refInvSettled = refundedInvoices
		.filter((r) => r.settled_at != null)
		.reduce((s, r) => s.plus(creatorOf(r.id)), ZERO);
	const refInvAnthers = refundedInvoices.reduce((s, r) => s.plus(anthersOf(r)), ZERO);
	const refInvTotal = refundedInvoices.reduce((s, r) => s.plus(D(r.total)), ZERO);
	push(
		"A refund or chargeback",
		CLOSE_ACCOUNTS.salesTaxPayable,
		"debit",
		refInvTax,
		"Tax returned with refunded and disputed renewals.",
	);
	push(
		"A refund or chargeback",
		CLOSE_ACCOUNTS.unsettledSupport,
		"debit",
		refInvUnsettled,
		"Directed support returned before its month settled — it never credited anybody.",
	);
	push(
		"A refund or chargeback",
		CLOSE_ACCOUNTS.dueToCreators,
		"debit",
		refInvSettled,
		"Directed support returned after settlement — the ledger's credits stand until the reversal build lands, and the Due-to-creators control flags that gap.",
	);
	push(
		"A refund or chargeback",
		CLOSE_ACCOUNTS.badgeRevenue,
		"debit",
		refInvAnthers,
		"Badge revenue returned with the refunded renewals.",
	);
	push(
		"A refund or chargeback",
		CLOSE_ACCOUNTS.stripeClearing,
		"credit",
		refInvTotal,
		"The buyer's renewal charge returned in full; Stripe kept its fee, which the entry expensed when the invoice was paid.",
	);

	// 7. The events whose builds do not exist yet — shown at zero, never invented.
	for (const unbuilt of UNBUILT_EVENTS) {
		lines.push({
			event: unbuilt.event,
			account: unbuilt.account,
			debit: "0.00",
			credit: "0.00",
			memo: unbuilt.memo,
			unbuilt: true,
		});
	}

	// The decision calls for "about eight lines a month": a summary entry, not a
	// transaction-per-row ledger — so the same account under the same event merges into
	// one line, with its memos combined. The schedules carry the per-row detail; the
	// entry is what a person checks and posts.
	const merged = new Map<string, ClosePackageLine>();
	for (const line of lines) {
		// A zero unbuilt line states a boundary and must never merge into a real one: its
		// note is the point of the line, and folding dispute fees into Payment Processing
		// Fees would otherwise absorb it into the refund's own fee line.
		const key = `${line.event}||${line.account}||${line.key ?? (line.unbuilt ? "unbuilt" : "")}`;
		const existing = merged.get(key);
		if (!existing) {
			merged.set(key, { ...line });
			continue;
		}
		existing.debit = money(D(existing.debit).plus(D(line.debit)));
		existing.credit = money(D(existing.credit).plus(D(line.credit)));
		if (line.memo !== existing.memo) existing.memo = `${existing.memo} ${line.memo}`;
	}

	const entryLines = [...merged.values()].map(({ key, ...line }) => line);

	const totalDebits = entryLines.reduce((s, l) => s.plus(D(l.debit)), ZERO);
	const totalCredits = entryLines.reduce((s, l) => s.plus(D(l.credit)), ZERO);

	// ── The reconciliation controls ────────────────────────────────────────────────
	const clearingMovement = entryLines
		.filter((l) => l.account === CLOSE_ACCOUNTS.stripeClearing && !l.unbuilt)
		.reduce((s, l) => s.plus(D(l.debit)).minus(D(l.credit)), ZERO);
	const impliedClearing = D(invoiceImplied?.implied ?? 0)
		.plus(D(purchaseImplied?.implied ?? 0))
		.plus(D(badgeImplied?.implied ?? 0));

	const opening = D(creditTotals?.before ?? 0);
	const during = D(creditTotals?.during ?? 0);
	// Expected is the liability through the month being closed, not every credit ever
	// written: a later cycle's settlement is a different month's liability, and counting it
	// would fail an old package regenerated after later months settled.
	const expectedCredits = opening.plus(during);
	// The entry's own Due-to-creators movement: what settlement credited, less what the
	// settled refunds relieved.
	const dueMovement = during.minus(refInvSettled);
	const impliedDue = opening.plus(dueMovement);
	const dueDifference = expectedCredits.minus(impliedDue);

	const empty =
		entryInvoices.length === 0 &&
		purchaseRows.length === 0 &&
		refundedPurchases.length === 0 &&
		badgeRows.length === 0 &&
		creditGroups.length === 0;

	// ── The verdict ─────────────────────────────────────────────────────────────────
	// One answer in the screen's own words. The Stripe clearing control is never a blocker
	// because it can neither pass nor fail here: it is a step the operator does by hand, and
	// listing it under `manualSteps` keeps "ready" from claiming Stripe agrees with the rows.
	const balanced = money(totalDebits) === money(totalCredits);
	const duePass = dueDifference.isZero();
	const blockers: string[] = [];
	if (!balanced) {
		blockers.push(
			`The entry does not balance: debits $${money(totalDebits)} against credits $${money(totalCredits)}.`,
		);
	}
	if (!duePass) {
		blockers.push(
			`Due to creators disagrees with the creator balances in Anthers' database by $${money(dueDifference)}.`,
		);
	}
	const ready = blockers.length === 0;
	const readiness: ClosePackage["readiness"] = {
		ready,
		summary: ready
			? "Every control this package can check passes. The Stripe clearing reconciliation remains the operator's step before the entry is posted."
			: "Do not post this package until the failed controls are resolved.",
		blockers,
		manualSteps: [
			`Reconcile Stripe clearing ($${money(impliedClearing)} implied by these entries) against the Stripe dashboard before posting; the package cannot verify Stripe's own balance.`,
		],
	};

	return {
		ok: true,
		package: {
			period: { key: rawPeriod.trim(), label: period.label, cycle, settledAt },
			empty,
			entry: {
				lines: entryLines,
				totalDebits: money(totalDebits),
				totalCredits: money(totalCredits),
				balanced,
			},
			readiness,
			schedules: {
				invoices: {
					rows: invoiceRows.map((r) => ({
						id: r.id,
						stripeInvoiceId: r.stripe_id,
						status: r.status,
						subtotal: money(D(r.subtotal)),
						tax: money(D(r.tax)),
						total: money(D(r.total)),
						processingFee: money(D(r.processing_fee)),
						discount: money(D(r.discount)),
						creatorLines: money(creatorOf(r.id)),
						anthersLine: money(anthersOf(r)),
						settled: r.settled_at != null,
						paidAt: r.paid_at ? new Date(r.paid_at).toISOString() : null,
					})),
					count: invoiceRows.length,
					totals: {
						subtotal: money(invoiceRows.reduce((s, r) => s.plus(D(r.subtotal)), ZERO)),
						tax: money(invTaxPlus(invoiceRows)),
						total: money(invoiceRows.reduce((s, r) => s.plus(D(r.total)), ZERO)),
						processingFee: money(invoiceRows.reduce((s, r) => s.plus(D(r.processing_fee)), ZERO)),
						creatorLines: money(invoiceRows.reduce((s, r) => s.plus(creatorOf(r.id)), ZERO)),
						anthersLine: money(invoiceRows.reduce((s, r) => s.plus(anthersOf(r)), ZERO)),
					},
				},
				purchases: {
					rows: purchaseRows.map((r) => ({
						id: r.id,
						type: r.type,
						amount: money(D(r.amount)),
						salesTax: money(D(r.sales_tax)),
						processingFee: money(D(r.processing_fee)),
						creatorEarnings: money(D(r.creator_earnings)),
						status: r.status,
						createdAt: new Date(r.created_at).toISOString(),
						refundedAt: refundedPurchases.find((p) => p.id === r.id)?.refunded_at
							? new Date(refundedPurchases.find((p) => p.id === r.id)!.refunded_at!).toISOString()
							: null,
					})),
					count: purchaseRows.length,
					totals: {
						amount: money(purchaseRows.reduce((s, r) => s.plus(D(r.amount)), ZERO)),
						salesTax: money(purTax),
						processingFee: money(purchaseRows.reduce((s, r) => s.plus(D(r.processing_fee)), ZERO)),
						creatorEarnings: money(
							purchaseRows.reduce((s, r) => s.plus(D(r.creator_earnings)), ZERO),
						),
					},
				},
				badgeCharges: {
					rows: badgeRows.map((r) => ({
						id: r.id,
						badgeLabel: r.badge_label,
						issuer: r.creator_id === platformId ? ("anthers" as const) : ("creator" as const),
						chargedAmount: money(D(r.charged_amount)),
						salesTax: money(D(r.sales_tax)),
						processingFee: money(D(r.processing_fee)),
						createdAt: new Date(r.created_at).toISOString(),
					})),
					count: badgeRows.length,
					totals: {
						chargedAmount: money(sumBadge(badgeRows, "charged_amount")),
						salesTax: money(sumBadge(badgeRows, "sales_tax")),
						processingFee: money(sumBadge(badgeRows, "processing_fee")),
						anthersLine: money(sumBadge(anthersBadges, "charged_amount")),
						creatorLines: money(sumBadge(creatorBadges, "charged_amount")),
					},
				},
				settlement: {
					credits: creditGroups.map((g) => ({
						kind: g.kind,
						fundedBy: g.funded_by,
						count: g.n,
						total: money(D(g.total)),
					})),
					remainder: remainderRows.map((r) => ({
						id: r.id,
						amount: money(D(r.amount)),
						description: r.description,
						createdAt: new Date(r.created_at).toISOString(),
					})),
					refundShortfalls: shortfallRows.map((r) => ({
						id: r.id,
						amount: money(D(r.amount)),
						description: r.description,
						createdAt: r.createdAt.toISOString(),
					})),
				},
			},
			controls: {
				stripeClearing: {
					monthMovement: money(clearingMovement),
					impliedBalance: money(impliedClearing),
					verifiable: false,
					state: "unverifiable",
					note: "This balance is implied by Anthers' own entries, from the first recorded row through this period; Anthers' rows cannot verify Stripe's own reported balance, so reconciling it against the Stripe dashboard is the operator's step. The implied figure carries the platform side of each purchase gross of the fee Stripe deducts from the platform balance, so it runs above the dashboard by the accumulated purchase-side fee figures — the first live reconciliation sizes that gap.",
				},
				dueToCreators: {
					opening: money(opening),
					movement: money(dueMovement),
					implied: money(impliedDue),
					expected: money(expectedCredits),
					difference: money(dueDifference),
					pass: duePass,
					state: duePass ? "pass" : "fail",
					note: "Expected is the sum of creator balances through the month being closed, excluding Anthers' own account, whose balance is Anthers' own money rather than a liability to a third party. Credits not yet transferred are a creator's balance and no transfer job exists, so that is every creator_credits row for other issuers up to this cycle. A difference means a settled invoice refunded while its ledger credits still stand, which is the reversal build the 2026-09-14 decision left open.",
				},
			},
			notes: [...BOUNDARY_NOTES],
		},
	};
}

/** The schedule's tax total covers every row shown, paused included — the schedule is the record. */
function invTaxPlus(rows: { tax: string }[]): Decimal {
	return rows.reduce((s, r) => s.plus(D(r.tax)), ZERO);
}
