// SPDX-License-Identifier: Apache-2.0
/**
 * Moderation vocabulary — the report taxonomy, the subject types, and the states
 * a moderated row can hold. Pure (no clock, no DOM, no I/O), like `attention.ts`
 * and `access.ts`, so the API, the web app and any future creator-side or labeler
 * tool all read the same list rather than each hard-coding its own.
 *
 * Two decisions are frozen here, and both are deliberate:
 *
 * 1. **Removal is a STATE, not a delete.** `ModerationStatus` is the whole
 *    vocabulary a moderated row can hold, and there is no terminal value that
 *    means "gone". Hiding is reversible and leaves the row, its author, its text
 *    and its timestamps intact — which is what lets appeals, creator-side tools
 *    and composable labelers layer on later as features rather than migrations.
 *
 * 2. **The taxonomy is small on purpose.** Eight reasons, chosen to be answerable
 *    by one operator looking at one comment: each either describes something the
 *    operator can see, or is `other` and carries the reporter's own words. There
 *    is deliberately no "misinformation" bucket — it is the one category that
 *    cannot be adjudicated from the artifact alone, and a queue full of reports
 *    nobody can act on trains the operator to ignore the queue. It also isn't a
 *    legal taxonomy: DMCA and other formal notice paths are a separate surface
 *    with their own required elements, not a radio button here.
 *
 * The reason a report carries and the reason an action records are the SAME
 * vocabulary, so an operator confirming a report doesn't have to translate it.
 */

/**
 * What a report or action points at.
 *
 * `comment` and `rating` are user-generated rows. `user` is a **person**, added
 * because a platform where adult creators and 13–17-year-olds share a space needs a
 * way to report a pattern of behavior, not only the one artifact that happens to
 * have survived. `work` is a published Work — added for DMCA takedown, where the
 * target of a notice is a Work rather than a comment or a review.
 *
 * Each is a new *value* rather than a new column and a branch in every query, which
 * is the whole reason these tables were built polymorphic.
 *
 * The three are not interchangeable in what an operator may *do* with them — see
 * `isModeratableContent`.
 */
export type ModerationSubjectType = "comment" | "review" | "user" | "work";

export const MODERATION_SUBJECT_TYPES: readonly ModerationSubjectType[] = [
	"comment",
	"review",
	"user",
	"work",
];

export function isModerationSubjectType(value: string): value is ModerationSubjectType {
	return (MODERATION_SUBJECT_TYPES as readonly string[]).includes(value);
}

/**
 * The three action families a subject belongs to, which is the distinction a single
 * hideability flag cannot carry.
 *
 * `content` is a comment or a review: it has a `moderation_status`, so hide and restore
 * are its actions. `account` is a person: suspension is its action, on the `users` row,
 * and hide/restore do not exist for it. `work` is a published Work: removal is a DMCA
 * takedown or a quarantine, each with its own service and record, while this queue may
 * correct its rating and route a report.
 *
 * 🚨 **Never read `isModeratableContent` as "is a person".** It is false for both an
 * account and a Work, and a console that treats the two as one offers a Work the person
 * actions — including a suspension that submits the Work's numeric id as a user id. This
 * mapping is how a client branches without making that mistake.
 */
export type ModerationSubjectFamily = "content" | "account" | "work";

/** Which family a subject type belongs to. Exhaustive over `ModerationSubjectType`. */
export function moderationSubjectFamily(value: ModerationSubjectType): ModerationSubjectFamily {
	switch (value) {
		case "comment":
		case "review":
			return "content";
		case "user":
			return "account";
		case "work":
			return "work";
	}
}

/**
 * Subject types that carry a `moderation_status` and can therefore be hidden and
 * restored. **A `user` cannot.** The omission is a shape distinction rather than a
 * gap: hiding a person is account suspension, and an account's state is the
 * `suspended_at`/`suspended_until` pair on its own row — written by
 * `services/moderation.ts`'s `suspendAccount`/`unsuspendAccount` rather than the
 * hide/restore path — because suspension has to answer what becomes of the person's
 * Works, their buyers' purchases, the support pointed at them and any payout in
 * flight, none of which a comment-shaped hide can express.
 *
 * Stating it as a predicate rather than leaving `hideSubject` to fail on a missing
 * column is what keeps the refusal legible — a 400 that says why, instead of a 500.
 */
export function isModeratableContent(value: ModerationSubjectType): boolean {
	return moderationSubjectFamily(value) === "content";
}

/**
 * Whether a report of this subject type must carry the reporter's own words.
 *
 * A comment or a review IS the evidence — an operator opens it and sees what the
 * reporter saw. A person is not: "harassment" against an account names no artifact,
 * and an operator receiving it has nothing to look at. So the eight reasons stay
 * exactly as they are (renaming one is a data migration, and all eight can be true of
 * a person) and the *intake* changes instead: a person report has to say where to
 * look. That is the answer to "the taxonomy may not fit a person" — it fits; what
 * doesn't transfer is the evidence being implied by the subject.
 */
export function reportRequiresDetails(value: ModerationSubjectType): boolean {
	return value === "user";
}

/**
 * The state of a moderated row. `visible` is the default every row is born with;
 * `hidden` withholds it from every public read. There is no third value, and in
 * particular no "deleted" — see the module note.
 */
export type ModerationStatus = "visible" | "hidden";

export const MODERATION_STATUSES: readonly ModerationStatus[] = ["visible", "hidden"];

/**
 * Which of the two groups a reason belongs to.
 *
 * 🚨 **The split is legal versus rule-breaking, and not urgent versus not** (Parker,
 * 2026-08-26, and it is the sharper framing). Everything in `law` is against the law and is
 * not up for discussion, debate or discretion on Anthers — so the group says what *kind of
 * thing* the report is, and urgency is conveyed by the ordering within each group and by
 * saying so in the subtitle. A grouping by urgency would have to rank a threat against a
 * piece of pornography, which is a judgment the reporter should not be asked to make and
 * the interface should not appear to have made.
 */
export type ModerationReasonGroup = "law" | "rules";

export interface ModerationReasonGroupDef {
	key: ModerationReasonGroup;
	heading: string;
	subtitle: string;
}

/**
 * The two headings, in the order they are shown.
 *
 * The legal group is first, and that ordering is one of the three mitigations that make
 * splitting the old `sexual` reason safe — see `MODERATION_REASONS` below.
 */
export const MODERATION_REASON_GROUPS: readonly ModerationReasonGroupDef[] = [
	{
		key: "law",
		heading: "Against the Law",
		subtitle: "Not ours to weigh. These reach a person straight away.",
	},
	{
		key: "rules",
		heading: "Against Our Rules",
		subtitle: "An operator reviews these. Listed most serious first.",
	},
] as const;

/**
 * A question a reporter meets before going on, and where it sends them instead.
 *
 * One reason carries one of these and it is the load-bearing half of splitting the sexual
 * reason in two. The control **switches the selection** rather than only warning: a warning
 * a reporter can read and ignore leaves the misfiled report filed, which is the whole thing
 * this is trying to prevent.
 */
export interface ModerationReasonConfirm {
	question: string;
	/** The reason code the control moves them to. */
	switchTo: string;
	switchLabel: string;
	/** What the button that keeps the current selection says. */
	keepLabel: string;
}

/** The report taxonomy. `value` is stored; everything else is what a reporter reads. */
export interface ModerationReason {
	value: string;
	group: ModerationReasonGroup;
	label: string;
	hint: string;
	confirm?: ModerationReasonConfirm;
}

/**
 * The reasons, grouped and ordered most serious first within each group.
 *
 * ⚠️ **Splitting the old `sexual` reason trades one safety property for another, and the
 * trade only works because of three specific mitigations.** The retired reason read
 * *"Explicit sexual material, or any sexual content involving minors"* — one line spanning a
 * crime and a rule-break — which was indiscriminate and therefore safe: every reporter
 * landed in a bucket that escalates. Split, a reporter could pick the rule-break for
 * something involving a minor. What makes the split worth it: **the legal group is ordered
 * first**, **the pornography hint names what it is not**, and **selecting it poses a
 * confirmation whose control switches the selection**. Removing any one of those three
 * re-opens the hole.
 *
 * ⭐ **"Pornographic Material" is the operative term and "sexually explicit" is the
 * definition, rather than the other way round** (Parker). The retired label leaned on
 * "explicit" to carry a distinction the word does not carry on its own and then defined it
 * in one word anyway. What the hint leans on instead is Anthers' own settled distinction
 * from the wiki's *Rating Standard* — *subject matter is not the same as treatment* — because "explicit" is
 * only a synonym for the thing being defined. 🚨 **The hint says "what Anthers allows at
 * all" rather than naming a rung**, because the boundary sits above the top of the rating
 * scale rather than above `mature`: once `adult` exists, a hint reading "beyond mature work"
 * would invite reports against work that is correctly rated and perfectly allowed.
 *
 * 🚨 **Never list queer lives as an example of mature work.** An early draft of the
 * pornography hint read *"Anthers allows mature work — nudity, sexuality as a subject, queer
 * lives"*, which asserts precisely the premise the wiki's *Rating Standard* exists to refuse: said at that length
 * it reads as agreement that queer life is an adult concept. The refusal belongs somewhere
 * long enough to *be* a refusal, which is `/abuse`, and nowhere shorter — anything that
 * fits in a hint reads as the concession rather than the refusal.
 */
export const MODERATION_REASONS: readonly ModerationReason[] = [
	{
		value: "csam",
		group: "law",
		label: "Child Sexual Abuse or Exploitation",
		hint: "Sexual Content involving anyone under 18, or an adult soliciting a minor. Reported to authorities, not only to us.",
	},
	{
		value: "violence",
		group: "law",
		label: "Threats or Violence",
		hint: "Threats of harm, incitement, or graphic violence.",
	},
	{
		value: "illegal",
		group: "law",
		// ⚠️ "Appears" stays. A reporter is not a lawyer, and the heading speaks to how the
		// report is handled rather than to how certain they have to be.
		label: "Something Else against the Law",
		hint: "Anything else that appears to break the law, excluding copyright infringement (see below).",
	},
	{
		value: "pornography",
		group: "rules",
		label: "Pornographic Material",
		hint: "Sexually explicit material beyond what Anthers allows at all. The distinction is not the subject matter but how it's treated: art that deals with sex, nudity or the body is allowed on Anthers; material made to function as pornography is not. Before reporting this, please be considerate of the notion that your personal discomfort level with a piece of mature content doesn't necessarily make it pornographic.",
		confirm: {
			question:
				"Does any of this involve someone under 18? If it might, report it as child sexual abuse or exploitation instead. That is a legal matter with a different process: it reaches a person immediately and is reported to authorities.",
			switchTo: "csam",
			switchLabel: "Report it as child sexual abuse instead",
			keepLabel: "No — everyone in it is an adult",
		},
	},
	{
		value: "unrated-mature",
		group: "rules",
		// 🚨 The label names no rung at all, and that is the choice worth keeping. Under-
		// declaration is one report whatever the size of the gap, so the reason covers the
		// whole scale — but a label reading "…that isn't marked Adult" would put the
		// expensive rung in front of every reporter deciding what to click, which is how a
		// rung meant to be rare becomes a general-purpose bucket for work somebody found
		// disturbing. That is the outcome the wiki's *Rating Standard* draws its rows to prevent, and the
		// value `unrated-mature` is left alone because renaming a stored reason code would
		// rewrite what past reports said they were about.
		label: "Work that isn't rated for what it shows",
		hint: "Work rated lower than what it actually depicts — something made for adults rated General, or explicit work rated Mature. This reads how a work is treated rather than what it is about: a story dealing with violence, sex or addiction is not under-rated for its subject. An operator can correct a rating, and the creator can appeal that.",
	},
	{
		value: "harassment",
		group: "rules",
		label: "Harassment or Hate",
		hint: "Targeted abuse, or attacks on a person or group.",
	},
	{
		value: "spam",
		group: "rules",
		label: "Spam or Advertising",
		hint: "Unsolicited promotion, scams, or repetitive posting.",
	},
	{
		value: "other",
		group: "rules",
		label: "Something Else",
		hint: "Tell us what's wrong and an operator will read it.",
	},
] as const;

/** The reasons in one group, in order. What a grouped picker iterates. */
export function reasonsInGroup(group: ModerationReasonGroup): ModerationReason[] {
	return MODERATION_REASONS.filter((r) => r.group === group);
}

export const MODERATION_REASON_VALUES: readonly string[] = MODERATION_REASONS.map((r) => r.value);

/**
 * Reason codes no longer offered, kept only so a stored row still reads as something.
 *
 * 🚨 **A retired reason is not a deleted one.** `moderation_reports.reason` and
 * `moderation_actions.reason` hold these verbatim, so rows carrying `sexual` exist and an
 * operator opening one has to see what the reporter actually picked rather than a raw code.
 * `isModerationReason` deliberately does **not** accept these — nothing may file a new one —
 * while `moderationReasonLabel` deliberately does.
 */
export const RETIRED_MODERATION_REASONS: readonly ModerationReason[] = [
	{
		value: "sexual",
		group: "law",
		label: "Sexual Content",
		hint: "Explicit sexual material, or any sexual content involving minors.",
	},
] as const;

export function isModerationReason(value: string): boolean {
	return MODERATION_REASON_VALUES.includes(value);
}

/** Human label for a stored reason code; falls back to the code for forward compatibility. */
export function moderationReasonLabel(value: string): string {
	return (
		MODERATION_REASONS.find((r) => r.value === value)?.label ??
		RETIRED_MODERATION_REASONS.find((r) => r.value === value)?.label ??
		value
	);
}

/**
 * The reasons that reach Anthers immediately — they page a person rather than waiting in
 * a queue — and that a community moderator never sees, whichever scope they hold.
 *
 * ⭐ **It is the `law` group, plus one retired code**, and stating it that way is the
 * point: the grouping a reporter sees and the routing they cannot see are the same
 * division, so a reason added to the legal group without being added here would be
 * presented as reaching a person straight away and would not.
 *
 * 🚨 **`sexual` stays in this list although nothing can file one any more.** Rows carrying
 * it were written while it was the code the form steered a child-safety reporter toward,
 * and a legacy row still has to escalate rather than going quiet. Removing it would make
 * the retirement of a *label* silently change the handling of *records*.
 *
 * 🚨 **Two other rules' reasons must never join it.** `pornography` and `unrated-mature`
 * go to Anthers' queue like everything non-legal, and adding them here would email abuse@
 * for every mis-rated Work.
 *
 * This is the taxonomy half of the split. The routing half — who a community-norms report
 * goes to instead — waits on the moderator appointment model, and does not gate this:
 * with no scopes yet, every report already reaches Anthers, and what was missing was
 * anybody being *told*.
 */
export const LEGAL_MODERATION_REASONS: readonly string[] = [
	...reasonsInGroup("law").map((r) => r.value),
	"sexual",
];

/** Does this reason demand escalation out of the queue, rather than a queue entry alone? */
export function isLegalReason(value: string): boolean {
	return LEGAL_MODERATION_REASONS.includes(value);
}

/**
 * What an operator did. Append-only vocabulary — every entry is a recorded decision.
 *
 * `reclassify` is a correction to a Work's maturity rating, and it is a third value rather
 * than a reuse of the first two because it is neither a hide nor a restore: nothing becomes
 * more or less reachable, and recording it as either would make the log lie about what
 * happened. `services/content-rating.ts` is the only thing that writes one.
 *
 * `suspend` and `unsuspend` act on a `user` subject and record the account action beside
 * the content ones, so an appeal reads one sequence — report, hide, suspend, unsuspend —
 * rather than reassembling history across tables. A suspension lifted by the expiry sweep
 * is an `unsuspend` row with both actor columns null, identical in shape to the lift an
 * operator performs by hand.
 *
 * `payout_review` records the conclusion of a suspension's earnings review, so the money
 * half of the sequence reads in the same log the account half does. The note carries the
 * finding: what an operator's review named as tainted, or that a clear released everything.
 * The subject is a `user` and the state it changes lives on the row (`payout_review_resolved_at`,
 * written by `services/payouts.ts`); the log row is the reasoning, appended rather than
 * edited, like every other entry here. A window that lapses releases the hold without a
 * finding, and the sweep records that as a `payout_review` row with both actor columns
 * null — the same convention as a swept `unsuspend`.
 *
 * `listing_corrected` records an operator editing a Work's listing fields (title,
 * description) through `services/work-edit.ts` — the same fields the creator's own edit
 * writes, changed by Anthers instead. It is its own value rather than a reuse of `hide` or
 * `reclassify` because it changes neither reachability nor the rating: what it changes is
 * what the Work's page and its network record say, and the note carries the corrected
 * fields' before-and-after so the sequence reads without re-deriving them. The
 * creator-facing consequence is a `listing_corrected` notification, and the edit goes
 * through the same service the creator's route does, so the record follows the row.
 */
export type ModerationActionType =
	| "hide"
	| "restore"
	| "reclassify"
	| "suspend"
	| "unsuspend"
	| "payout_review"
	| "listing_corrected";

/**
 * Who decided. v1 has exactly one operator, but the column exists from day one
 * because comments carry `atproto_uri` and federation means the deciding
 * authority stops being a given. Backfilling "who was this authority?" onto a
 * log written under the assumption there was only ever one is the expensive
 * version of this change; a text column with a default is the cheap one.
 */
export type ModerationActorRole = "operator" | "creator" | "automated";

/** Free-text bounds, enforced identically at the API boundary and in the UI. */
export const REPORT_DETAILS_MAX = 1000;
export const MODERATION_NOTE_MAX = 1000;

/**
 * The shortest note that can explain closing a public abuse report.
 *
 * Closing is a decision somebody may have to defend long after the operator has forgotten
 * it, so "dismissed" with no words is not a record. The service enforces this floor and
 * the review form reads the same value, so the console cannot offer a close the API refuses.
 */
export const ABUSE_OUTCOME_NOTE_MIN = 10;

/**
 * The one sentence the People read gives for an id that names no account.
 *
 * ⚠️ **Shared rather than written twice**, because the console has to tell "this account does
 * not exist" apart from "the request failed": the load helper hands the page the server's
 * `error` string and no status, and a page that guessed at that difference would either frame
 * an outage as a not-found or show a not-found as a red failure. Both sides import this, so a
 * later reword moves the 404 body and the frame together. It is the answer for a malformed
 * id as well as an absent one — neither names an account, and the distinction between them
 * is not one the operator can act on differently.
 */
export const PERSON_NOT_FOUND_MESSAGE = "No account with that id";

/** A report's lifecycle. Resolution is a fact about the report, not about the content. */
export type ReportStatus = "open" | "resolved" | "dismissed";

export const REPORT_STATUSES: readonly ReportStatus[] = ["open", "resolved", "dismissed"];

/**
 * What a legal hold can name. Deliberately small — add a kind when a sweep needs it.
 *
 * Each value names exactly one table, because ids collide across tables: `report` is a
 * `moderation_reports` row, `abuse_report` an `abuse_reports` row, and `dmca_notice` a
 * `dmca_notices` row. The list lives here so the hold service, the operator route's schema
 * and the console cannot disagree about what a hold may point at — a kind the console could
 * not offer would be a sweep with no reachable off switch.
 */
export const HOLD_SUBJECT_TYPES = [
	"user",
	"work",
	"report",
	"abuse_report",
	"dmca_notice",
] as const;

export type HoldSubjectType = (typeof HOLD_SUBJECT_TYPES)[number];
