// SPDX-License-Identifier: Apache-2.0
/**
 * Content ratings — the maturity a Work carries, and the notes that describe it.
 *
 * Pure (no clock, no DOM, no I/O), like `moderation.ts` and `attention.ts`, so the API, the
 * web app and any future creator-side or labeler tool read the same vocabulary rather than
 * each hard-coding its own. This file is the transcription and the place a value is added.
 *
 * **Two public wiki pages own this between them and they do not overlap.** *The Rating
 * Standard* is the authority on what the values *mean* — the row-by-row table, where each
 * line falls, what may never be a factor, and worked examples. *Content Standards* is the
 * authority on what a rating *costs* and how that is enforced. Read the first before rating
 * anything or adding a value; read the second before building a surface that acts on one.
 *
 * Three decisions are frozen here.
 *
 * 1. **The rating decides access, and it is the highest row of one matrix.** A Work carries
 *    exactly one `MaturityRating`, and that single value is what a user filter reads and
 *    what the Adult rung attaches to. A creator declares it by marking each kind of content in
 *    `RATING_ROWS`, and the rows marked at a rung are the Work's notes. A note carries no access
 *    consequence of its own — 🚨 **a note may be read by a user's own filter and may never
 *    drive a platform default**, so the most one can cost a creator is a blur shown to
 *    somebody who asked to be warned about exactly that.
 *
 * 2. **`unrated` is a real state and not a missing value.** Defaulting a Work to `general`
 *    would assert a rating on a creator's behalf that nobody asked them for, and would make
 *    an unanswered question indistinguishable from an answered one. That distinction is
 *    exactly what a report of *"this is mature and is not labeled as mature"* has to be able
 *    to draw, so it is a value rather than a null.
 *
 * 3. 🚨 **Two standing principles bound what `mature` may ever mean, and neither is open
 *    here.** A queer person existing in a story does not make it mature — neither does a
 *    trans character, a same-sex relationship, or a discussion of identity, and political
 *    pressure to classify these as adult content is the pressure the category exists to
 *    resist. And subject matter is not the same as treatment: work *about* addiction,
 *    violence or sexuality is not rated for its subject, because depiction, explicitness and
 *    intent are what a rating reads. The wiki's *The Rating Standard* § What Is Never a Factor carries both, together
 *    with the full list of what may never move a Work along the scale.
 */

import type { WorkType } from "./content.js";

/**
 * What a Work is rated.
 *
 * - `unrated` — nobody has said. Every Work is born here, and release is refused until
 *   somebody answers.
 * - `general` — its creator says anyone can meet it.
 * - `mature` — its creator (or an operator) says it is made for adults. A warning and a
 *   filter input, carrying no access consequence at all.
 * - `adult` — explicit sexual depiction central to the work, or, on the visual grid, extreme
 *   violence or drug use that is the work's focus (see `RATING_ROWS`). Reachable only by an account that has opted
 *   in and verified an adult, and invisible to everyone else. It costs its creator nothing:
 *   Adult work may be free, may be Public Access, and earns the Time Pool.
 *
 * 🚨 **Nothing above `adult` is a rating.** Work made for the purpose of sexual
 * gratification is not published on Anthers at all, so there is no rung for it. What there is
 * instead is a cell: the `notPublished` line on the sexual content row of `RATING_ROWS`, which
 * a creator answers a row at and which is refused release as `not-published` — and which an
 * operator's correction can land a released Work in, with the removal that follows as a
 * recorded state. The report taxonomy's `pornography` reason names the same boundary from the
 * reporting side. The rung is named
 * **Adult** rather than "adults-only" deliberately, to avoid collision with the ESRB's
 * existing AO rating.
 *
 * ⚠️ **The scale is complete and permanent; which of its rungs Anthers accepts is a
 * separate switch** — `ACCEPTED_MATURITY_RATINGS` below. Content of every kind on this scale
 * exists in the world whether or not Anthers hosts it, so the standard has to be able to
 * name all of it, and refusing a rung is then a decision *about* a classification rather
 * than a hole in the classification.
 */
export type MaturityRating = "unrated" | "general" | "mature" | "adult";

export const MATURITY_RATINGS: readonly MaturityRating[] = [
	"unrated",
	"general",
	"mature",
	"adult",
];

export function isMaturityRating(value: string): value is MaturityRating {
	return (MATURITY_RATINGS as readonly string[]).includes(value);
}

/**
 * A rating somebody can actually choose.
 *
 * `unrated` is excluded by construction rather than by convention, so a picker cannot offer
 * it and an input type cannot accept it — it is the state a Work is born in and leaves, and
 * a client able to set it could un-release a Work by a side door.
 */
export type DeclarableMaturity = Exclude<MaturityRating, "unrated">;

export interface MaturityRatingDef {
	value: DeclarableMaturity;
	label: string;
	hint: string;
}

/** What a creator picks between. `unrated` is not offered — it is what they are leaving. */
export const MATURITY_CHOICES: readonly MaturityRatingDef[] = [
	{
		value: "general",
		label: "General",
		hint: "Anyone can meet this. Most work on Anthers is General.",
	},
	{
		value: "mature",
		label: "Mature",
		// ⚠️ Says nothing about the blur, which is a deliberate omission rather than a
		// stale one. Mature work does blur by default — see `DEFAULT_MATURITY_DISPLAY`
		// below, and the user filters in `services/content-preferences.ts` — but a hint
		// is what a creator reads while choosing a rating, and leading with the
		// consequence invites them to pick the rung by its cost rather than by what the
		// work is. The consequence is published where it can be read whole: the wiki's
		// *Safety & Conduct → Content Standards → The Rating Standard*, § What Each Rung
		// Costs You.
		hint: "Made for adults — not because of what it is about, but because of how it treats it. A story that deals with violence, sex or addiction is not Mature for its subject; depiction, explicitness and intent are what this reads.",
	},
	{
		value: "adult",
		// ⭐ The hint says what the rung DOES and, just as deliberately, what it does not do.
		// It restricts who may reach a Work and touches nothing about what its creator may
		// charge or earn — Adult work may be free, may be Public Access, and earns the Time
		// Pool like anything else. Saying so is not reassurance padding: the rating was
		// paid-only until 2026-08-28, and a creator who assumed the old cost would
		// under-declare to avoid a price that no longer exists, which is the exact pressure
		// The wiki's *The Rating Standard* is built to remove.
		//
		// It describes the rung itself and not whether Anthers is currently accepting work
		// at it — that is `ACCEPTED_MATURITY_RATINGS`, it changes, and a sentence here would
		// go stale.
		label: "Adult",
		hint: "Explicit sexual depiction central to the work, or extreme violence or drug use that is the work's focus. This changes who can reach it and nothing else: only people who have opted in and verified that they are adults. You can still price it however you like, still leave it free in Public Access, and it still earns from the Time Pool.",
	},
] as const;

/**
 * The rungs Anthers currently accepts a Work at.
 *
 * 🚨 **This is an operational switch and not a property of the scale**, which is why it is a
 * separate list rather than a shorter `MaturityRating`. The wiki's *The Rating Standard* § Classifying a Work Is
 * Not the Same as Accepting It owns the distinction: a Work at a rung Anthers does not
 * accept is rated correctly and refused release with a reason naming the rung, rather than
 * being pushed into under-declaring at the rung below — which is the pressure the whole
 * standard exists to remove.
 *
 * ⚠️ **A rung can close again, and doing so is the correct response rather than a failure.**
 * The switch answers to two independent inputs that can disagree: what Anthers can moderate,
 * and what our processor will handle. If the queue outruns whoever is reading it, a rung
 * comes off this list, and `releaseRatingRefusal` below takes the accepted set as an argument
 * so that branch can be exercised whichever way the switch happens to be set.
 *
 * ⭐ **`adult` is on this list because every fence it needs is real** — the invisibility to
 * anyone who has not opted in, the adulthood verification behind the opt-in, and the user's
 * own controls, which a guardian can lock. Opening it before those existed would have opened a
 * rung with none of them, which is precisely the failure the *Content Standards* page's
 * deferral principle names. **If a rung is ever added here again, that is the bar**: the
 * fences before the content, never afterwards. ⚠️ A price, a Public Access exclusion and a
 * Time Pool exclusion are NOT fences and must not be re-added as properties of the rating:
 * they cost Adult creators income while keeping nobody out whom verification does not.
 *
 * A constant rather than configuration, deliberately: both inputs are judgments that deserve
 * a commit and a user, not an environment variable somebody can flip without one.
 */
export const ACCEPTED_MATURITY_RATINGS: readonly DeclarableMaturity[] = [
	"general",
	"mature",
	"adult",
];

/**
 * Does reaching a Work at this rating require a verified adult?
 *
 * 🚨 **Unknown values answer `true`, and that is the whole reason this is a function rather
 * than `maturity === "adult"` at each call site.** Every gate in the system reads this, and
 * the two ways it can be wrong are not symmetric: refusing an adult something they should
 * have is a complaint, and showing a minor something they should not is the failure the rung
 * exists to prevent. So a rating this build does not recognize — a value from a newer
 * deployment during a rolling migration, a corrupted row, a rung added above `adult` later —
 * is treated as needing verification rather than waved through.
 *
 * ⭐ **Err toward not showing it** (Parker, 2026-08-28): *"I'd rather have someone not see
 * Adult content when they should than see Adult content when they shouldn't."* This function
 * is where that instruction lives, and anything that learns to compare against `"adult"`
 * directly has opted out of it.
 */
export function requiresAdultVerification(maturity: string | null | undefined): boolean {
	if (maturity == null) return true;
	// The ratings that are known to need nothing. Anything else — including a value this
	// build has never heard of — falls through to `true`.
	return maturity !== "unrated" && maturity !== "general" && maturity !== "mature";
}

/** Does Anthers currently accept Works at this rung? */
export function isRatingAccepted(
	value: MaturityRating,
	accepted: readonly MaturityRating[] = ACCEPTED_MATURITY_RATINGS,
): boolean {
	return accepted.includes(value);
}

/**
 * Why a Work's rating stops it being released, or null when nothing does.
 *
 * - `undeclared` — nobody has rated it. Every Work is born `unrated`, and release is what
 *   makes it somebody else's business, so this is the moment to have asked.
 * - `closed` — it is rated at a rung Anthers is not currently accepting.
 *
 * ⚠️ **The two are separate results because they are separate messages.** *"Say which this
 * is"* is a thing the creator can fix in one click; *"Anthers is not taking Adult work right
 * now"* is not something they can fix at all, and telling them the first when it is the
 * second reads as an error they should retry.
 *
 * ⚠️ **The not-published line is NOT a third result here, because it is not a rating.** It is
 * a row answer that sits above every rung, so it is asked about the matrix before the rating
 * is read: `notPublishedRow` is the test, and `services/work-release.ts` refuses a Work that
 * answers one at the line with a reason naming the row (the wiki's *Content Standards* §
 * Beyond Adult, Work Is Not Published).
 *
 * The order matters: `unrated` is not on the accepted list either, so checking acceptance
 * first would answer an undeclared Work with the closed-rung message.
 */
export type ReleaseRatingRefusal = "undeclared" | "closed";

export function releaseRatingRefusal(
	rating: MaturityRating,
	accepted: readonly MaturityRating[] = ACCEPTED_MATURITY_RATINGS,
): ReleaseRatingRefusal | null {
	if (rating === "unrated") return "undeclared";
	return isRatingAccepted(rating, accepted) ? null : "closed";
}

/**
 * How cautious a rating is, so "more cautious" can be compared rather than enumerated.
 *
 * This is the whole of the rule that lets a creator raise their own rating after an operator
 * has corrected it while refusing to let them lower it — see `services/content-rating.ts`.
 * Writing it as an order rather than as a pair of `if`s is what keeps that rule true if a
 * fourth value is ever added between these.
 */
const CAUTION: Record<MaturityRating, number> = { unrated: 0, general: 1, mature: 2, adult: 3 };

/** Is `next` at least as cautious a rating as `current`? */
export function isAtLeastAsCautious(next: MaturityRating, current: MaturityRating): boolean {
	return CAUTION[next] >= CAUTION[current];
}

/**
 * The rung immediately below `rating`, or null at the bottom of the scale.
 *
 * ⭐ **This is what an appeal against a correction asks for, and there is only ever one
 * answer.** A creator may raise their own rating whenever they like, so an appeal is
 * downward by construction; and asking to drop two rungs at once would be asking an operator
 * to concede two separate judgments in one request. `null` at `general` is the useful half —
 * a creator whose rating was corrected *down* has nothing to appeal, because raising it back
 * is theirs to do in one click.
 *
 * Reads the same `CAUTION` order `isAtLeastAsCautious` does, so a value inserted into the
 * scale is picked up here rather than needing a second table to be remembered.
 */
export function rungBelow(rating: MaturityRating): DeclarableMaturity | null {
	const target = CAUTION[rating] - 1;
	const below = MATURITY_CHOICES.find((c) => CAUTION[c.value] === target);
	return below?.value ?? null;
}

/** Human label for a stored rating; falls back to the code for forward compatibility. */
export function maturityLabel(value: string): string {
	if (value === "unrated") return "Unrated";
	return MATURITY_CHOICES.find((r) => r.value === value)?.label ?? value;
}

/**
 * What a user has asked to meet at a given rung.
 *
 * - `hide` — the Work is absent from listings entirely. Still reachable by a direct link if
 *   the user has access to it, which is what separates this from the Adult opt-in.
 * - `blur` — the Work is listed, with its cover obscured behind a label until the user
 *   chooses to see it. Friction and a warning rather than suppression.
 * - `show` — no treatment at all.
 *
 * 🚨 **This is the user deciding what they meet, and it is never platform-side
 * suppression.** The pattern is Reddit's, and the wiki's *Content Standards* is explicit about the distinction:
 * the platform picks the default and makes the choice explicit, rather than deciding what
 * anybody sees. A Work is not demoted, delisted for others, or paid less because somebody
 * blurred it.
 */
export type MaturityDisplay = "hide" | "blur" | "show";

export const MATURITY_DISPLAYS: readonly MaturityDisplay[] = ["hide", "blur", "show"];

export function isMaturityDisplay(value: string): value is MaturityDisplay {
	return (MATURITY_DISPLAYS as readonly string[]).includes(value);
}

/**
 * What a user meets before they have said anything.
 *
 * 🚨 **Mature blurs for everybody, signed in or out**, which is the default that makes the
 * rung mean something: the Work stays listed, searchable, reachable and earning, and what a
 * user meets before choosing is a blurred cover and a label. That is friction and a
 * warning rather than suppression, and it is why Mature can honestly be described as
 * carrying no access consequence.
 *
 * **Adult defaults to `hide`**, but the default is not what keeps Adult work away from
 * somebody — the account-level opt-in and the adulthood verification do that, in
 * `services/content-preferences.ts`, and a user who has not cleared both never has a Work
 * to apply this to. This is the preference that applies *after* they have.
 */
export const DEFAULT_MATURITY_DISPLAY: Record<DeclarableMaturity, MaturityDisplay> = {
	general: "show",
	mature: "blur",
	adult: "hide",
};

export interface MaturityDisplayDef {
	value: MaturityDisplay;
	label: string;
	hint: string;
}

/** The three choices, in the order they are offered — least to most visible. */
export const MATURITY_DISPLAY_CHOICES: readonly MaturityDisplayDef[] = [
	{
		value: "hide",
		label: "Hide",
		hint: "Keep it out of what I browse. I can still open it from a direct link.",
	},
	{ value: "blur", label: "Blur", hint: "List it, and cover it until I choose to look." },
	{ value: "show", label: "Show", hint: "No cover and no warning." },
] as const;

/**
 * A content note — what someone meeting this work should know is in it.
 *
 * ⭐ **A note is a row of the rating matrix marked at any rung**, so the notes and the rating
 * are one answer rather than two (Parker, 2026-09-18): a creator marks each kind of content
 * *None*, General, Mature or Adult, the Work takes the highest rung any row reaches, and
 * every row marked at a rung is a note. A note still carries no access consequence of its own.
 * The identifiers are the stored values and outlived the labels, so `sexual-themes` is labeled
 * *Sexual Content* after the Rating Standard's row.
 */
export type ContentNote =
	| "violence"
	| "sexual-themes"
	| "substance-use"
	| "self-harm"
	| "horror"
	| "language";

/**
 * What a row of the matrix says about a Work: not in it, in it at a rung, or at the line where
 * work is not published on Anthers at all.
 *
 * 🚨 **`not-published` is an answer a row takes and is never a rating.** It is the fourth
 * column of the standard's tables — the wiki's *The Rating Standard* — and it sits above Adult
 * for the one row that reaches it (Sexual Content). A Work with a row at that line carries no
 * rating: the rows do not add up to one, which is what `ratingFromRows` returning null says,
 * and the rating column is not where that line lives. Only `RATING_ROWS`' own `notPublished`
 * says which rows have the line, and `normalizeMaturityRows` drops it on every other row.
 */
export type RowLevel = "none" | DeclarableMaturity | "not-published";

/**
 * A cell of the standard's table: the column a row's answer lands in, which is a rung or the
 * not-published line. What an operator's correction names beside the row it names — see
 * `rowReachesCell` and `services/content-rating.ts`.
 */
export type RatingCell = Exclude<RowLevel, "none">;

/** Every cell of the standard's table, in the order the columns are printed. */
export const RATING_CELL_VALUES: readonly RatingCell[] = [
	"general",
	"mature",
	"adult",
	"not-published",
];

export function isRatingCell(value: string): value is RatingCell {
	return (RATING_CELL_VALUES as readonly string[]).includes(value);
}

/**
 * Which grid a Work is rated on, decided by its type and by nothing else (Parker, 2026-09-18:
 * *"let's try two and see how it feels"*).
 *
 * - `visual` — the full grid, for what a Work shows: video, images, comics, games, software,
 *   physical goods and services.
 * - `light` — for what a Work says or sounds like: writing, books, music and other audio. Each
 *   kind of content is answered *None*, *General* or *Explicit*, because *"people are used to
 *   the fact that music ratings are really just 'explicit or not'"*, and only sexual content
 *   reaches Adult.
 *
 * ⭐ **Both grids ask about the same six kinds of content**, because a user's filter reads them.
 * A grid that skipped a row would leave the filter to treat the missing answer either as present,
 * hides every song from a user who hides horror, or as *None*, which nobody said. So the
 * grids differ only in which answers each row offers and where each begins, and they store the
 * same values: *In It* is `general` and *Explicit* is `mature`.
 */
export type RatingGrid = "visual" | "light";

/**
 * The Work types rated on the light grid. Every other type is rated on the visual grid, and so is
 * a type this build does not know, because the visual grid is the one that asks more.
 */
export const LIGHT_GRID_TYPES = [
	"text",
	"ebook",
	"music",
	"audio",
] as const satisfies readonly WorkType[];

export function gridFor(type: string | null | undefined): RatingGrid {
	return (LIGHT_GRID_TYPES as readonly string[]).includes(type ?? "") ? "light" : "visual";
}

/**
 * What each answer is called on each grid. The value stored for it is the same on both.
 *
 * Parker, 2026-10-16: **"Not in It" is "None" and "In It" is "General".** The labels name the
 * rung rather than the editorial act — a table column reads faster when it says what the row
 * now means than when it says what the creator did to it, and the same word on both grids
 * keeps the two grids' answers in one vocabulary wherever they land side by side.
 */
export const GRID_ANSWER_LABELS: Record<RatingGrid, Record<RowLevel, string>> = {
	visual: {
		none: "None",
		general: "General",
		mature: "Mature",
		adult: "Adult",
		"not-published": "Not Published",
	},
	light: {
		none: "None",
		general: "General",
		mature: "Explicit",
		adult: "Adult",
		"not-published": "Not Published",
	},
};

/**
 * The published standard at the wiki — *The Rating Standard*. The page the rating surfaces'
 * *Learn More About Our Ratings* link opens in a new tab, and the authority every cell's
 * ⓘ line is a transcription of. A real address, not a route: the wiki publishes at its own
 * domain, `anthers.wiki`, separate from the site's own SPA.
 */
export const RATINGS_WIKI_URL = "https://anthers.wiki/safety-conduct/the-rating-standard";

/**
 * One row of the rating matrix: a kind of content, and where each rung begins on it on each grid.
 *
 * 🚨 **The wiki's *The Rating Standard* owns these lines, and this is their transcription.** Its
 * two tables and these must say the same thing, cell for cell, because the creator reads these
 * while choosing and an operator reads those while correcting. A rung set to null is one the
 * standard says the row never reaches on that grid, which the matrix shows and does not offer.
 */
export interface RatingRowDef {
	/** The stored value, which is also the note a row marked at any rung puts on the Work. */
	note: ContentNote;
	label: string;
	/** Where each rung begins on this row, on each grid, or null where the row never reaches it. */
	rungs: Record<RatingGrid, Record<DeclarableMaturity, string | null>>;
	/**
	 * The words of this row's **Not published** cell, on both grids, where the row has a line
	 * past Adult at all.
	 *
	 * ⚠️ **Absent on every row but Sexual Content, and that absence is the rule rather than a
	 * gap in the transcription**: nothing crosses out of the allowed range except the sexual
	 * content row (the wiki's *The Rating Standard* § The Table for Visual Work). A row without
	 * it cannot take `"not-published"` as an answer — `normalizeMaturityRows` drops it — and
	 * `rowReachesCell` refuses it as a cell a correction may name.
	 */
	notPublished?: string;
	/** Said beside the row's name in a hoverable (i), where the row has a line past its last rung. */
	after?: string;
}

/**
 * The rows, in the order the matrix and the notes are shown.
 *
 * ⚠️ **On the visual grid, Adult is reachable on three rows and on no others**: sexual content,
 * violence and substance use, which are the MPA's NC-17 descriptors adapted (Parker,
 * 2026-09-18). Self-harm and horror stop at Mature, and language never rates at all. On Violence
 * and Substance use the Adult line is the work's focus rather than any moment in it, because
 * Adult costs a creator discoverability and the standard draws expensive lines tightly: a story
 * with graphic violence in it, on-screen dismemberment included, is Mature.
 *
 * ⚠️ **On the light grid, only sexual content reaches Adult**, at the visual grid's own line,
 * because parents and payment processors draw that line rather than the medium. Violence and
 * substance use stop at Explicit, as a bookshop shelves a violent novel openly. Language may be
 * marked Explicit, and that is its creator's call alone: an operator never raises a Work over
 * language, which is the rule that keeps the Explicit label from falling on some artists and not
 * others.
 */
export const RATING_ROWS: readonly RatingRowDef[] = [
	{
		note: "violence",
		label: "Violence",
		rungs: {
			visual: {
				general:
					"Conflict, peril or injury shown without dwelling on it; stylized, fantasy or cartoon violence",
				mature:
					"Realistic injury in sustained detail: gore, mutilation or torture shown rather than implied",
				adult:
					"Exceptionally graphic, prolonged violence as the work's focus, such as torture or dismemberment dwelt on for its own sake",
			},
			light: {
				general: "Conflict, peril, injury or death, described without dwelling on it",
				mature: "Gore, mutilation or torture described in sustained, graphic detail",
				adult: null,
			},
		},
	},
	{
		note: "sexual-themes",
		label: "Sexual Content",
		rungs: {
			visual: {
				general: "Romance and attraction; sex implied or cut away from; nudity that isn't sexual",
				mature: "Sexual activity depicted rather than implied; sexually oriented nudity",
				adult:
					"Explicit sexual depiction central to the work, made for something other than arousal",
			},
			light: {
				general: "Romance and attraction; sex implied or skipped over; nudity that isn't sexual",
				mature: "Sex described on the page rather than implied; sexually oriented nudity",
				adult:
					"Explicit sexual description central to the work, made for something other than arousal",
			},
		},
		notPublished: "Made for the purpose of sexual gratification",
		after: "Anything made for the purpose of sexual gratification isn't published on Anthers.",
	},
	{
		note: "substance-use",
		label: "Substance Use",
		rungs: {
			visual: {
				general: "Presence, reference, use, consequence, addiction or recovery",
				mature: "Use depicted in reproducible real-world detail: method, dose or synthesis",
				adult: "Pervasive, graphic drug use as the work's focus, depicted with extreme realism",
			},
			light: {
				general: "Presence, reference, use, consequence, addiction or recovery",
				mature: "Use described in reproducible real-world detail: method, dose or synthesis",
				adult: null,
			},
		},
	},
	{
		note: "self-harm",
		label: "Self-Harm and Suicide",
		rungs: {
			visual: {
				general: "Presence, aftermath, ideation, discussion or recovery",
				mature: "Method depicted in reproducible detail",
				adult: null,
			},
			light: {
				general: "Presence, aftermath, ideation, discussion or recovery",
				mature: "Method described in reproducible detail",
				adult: null,
			},
		},
	},
	{
		note: "horror",
		label: "Intense Horror",
		rungs: {
			visual: {
				general: "Dread, threat, jump scares, monsters, non-graphic death",
				mature:
					"Sustained graphic body horror or torture, or extended depiction of extreme distress",
				adult: null,
			},
			light: {
				general: "Dread, threat, monsters, non-graphic death",
				mature:
					"Sustained graphic body horror or torture, or extended description of extreme distress",
				adult: null,
			},
		},
	},
	{
		note: "language",
		label: "Strong Language",
		rungs: {
			visual: {
				general: "Any, at any amount. Language never changes this grid's rating.",
				mature: null,
				adult: null,
			},
			light: {
				general: "Swearing or crude language that you wouldn't call explicit",
				mature: "Language you'd label explicit. That's your call, and never an operator's.",
				adult: null,
			},
		},
	},
] as const;

export interface ContentNoteDef {
	value: ContentNote;
	label: string;
}

/** The notes, drawn from the matrix's rows so the two can never name different things. */
export const CONTENT_NOTES: readonly ContentNoteDef[] = RATING_ROWS.map((row) => ({
	value: row.note,
	label: row.label,
}));

/** What a creator has marked, row by row. A row absent from it has not been answered. */
export type MaturityRows = Partial<Record<ContentNote, RowLevel>>;

/**
 * Keep only rows this build knows, at levels those rows can take on the Work's grid.
 *
 * ⚠️ **A level a row cannot reach is dropped, not lowered**, so a request marking Self-Harm as
 * Adult leaves that row unanswered rather than quietly answering it at Mature on the creator's
 * behalf. Anything unreadable is treated as no answer at all.
 */
export function normalizeMaturityRows(input: unknown, grid: RatingGrid): MaturityRows {
	const rows: MaturityRows = {};
	if (input == null || typeof input !== "object") return rows;
	const given = input as Record<string, unknown>;
	for (const row of RATING_ROWS) {
		const level = given[row.note];
		if (level === "none") rows[row.note] = "none";
		// ⚠️ The not-published line is kept only on a row that HAS one, the same way a rung a
		// row never reaches is dropped rather than lowered: marking Self-Harm as Not Published
		// leaves the row unanswered rather than answering it past the top of its own column.
		else if (level === "not-published" && row.notPublished !== undefined) {
			rows[row.note] = "not-published";
		} else if (
			(level === "general" || level === "mature" || level === "adult") &&
			row.rungs[grid][level] !== null
		) {
			rows[row.note] = level;
		}
	}
	return rows;
}

/**
 * The rating the rows add up to: the highest rung any row reaches, and General when every row
 * is *None* or General. Null until every row is answered, because an unanswered row is not
 * a declaration of anything, and a rating assembled from half a matrix would be the editor
 * answering the rest on the creator's behalf.
 *
 * ⚠️ **Null as well when a row is answered at the not-published line**, and that null is a
 * different fact from an unanswered row: the rows are complete and they do not add up to a
 * rating, because the Work is not published here at all (the wiki's *Content Standards* §
 * Beyond Adult, Work Is Not Published). `notPublishedRow` is how a caller tells the two apart.
 *
 * It reads the rows as given, so rows from a request are put through `normalizeMaturityRows`
 * for the Work's grid first; that is what keeps a language row marked Explicit from rating a
 * visual Work.
 */
export function ratingFromRows(rows: MaturityRows): DeclarableMaturity | null {
	let rating: DeclarableMaturity = "general";
	for (const row of RATING_ROWS) {
		const level = rows[row.note];
		if (level === undefined) return null;
		if (level === "not-published") return null;
		if (level !== "none" && CAUTION[level] > CAUTION[rating]) rating = level;
	}
	return rating;
}

/**
 * The row of the matrix that a note names, or undefined for a note this build does not know.
 *
 * The lookup a caller with a stored or requested row code uses to reach that row's own cells,
 * so no site has to write a second table of which row reaches what.
 */
export function ratingRowFor(note: ContentNote): RatingRowDef | undefined {
	return RATING_ROWS.find((row) => row.note === note);
}

/**
 * Whether this row reaches this cell on the grid the Work is rated on.
 *
 * The one test of "is that a cell this row has", read by everything that takes a row and a
 * cell from a person rather than from the table: an operator's correction names both and is
 * refused if the cell is one the row never reaches (a Violence row cannot land in Not
 * Published, and a light-grid Violence row cannot land in Adult). Drawn from the same table
 * the creator reads, so no vocabulary is written freehand.
 */
export function rowReachesCell(row: RatingRowDef, grid: RatingGrid, cell: RatingCell): boolean {
	if (cell === "not-published") return row.notPublished !== undefined;
	return row.rungs[grid][cell] !== null;
}

/**
 * The row answered at the not-published line, or null when no row is.
 *
 * 🚨 **The one test of "is this Work at the line", shaped like `isRatingComplete`.** It
 * normalizes the rows for the Work's own grid first — a stored row is an answer read against
 * the grid its Work's kind is rated on, and nothing here may guess — so a raw column value
 * and a normalized one answer the same. At most one row can ever be at the line, because the
 * line exists on the sexual content row only; the loop is written over `RATING_ROWS` rather
 * than hard-coding that row so a second line added to the table is picked up here.
 */
export function notPublishedRow(
	rows: MaturityRows | null | undefined,
	grid: RatingGrid,
): ContentNote | null {
	const normalized = normalizeMaturityRows(rows, grid);
	for (const row of RATING_ROWS) {
		if (normalized[row.note] === "not-published") return row.note;
	}
	return null;
}

/**
 * Whether every row of the matrix is answered, which is what being rated means.
 *
 * 🚨 **A rated Work has every row answered, with no exceptions** (Parker, 2026-09-18). *None*
 * exists so that General means only a General-acceptable form of the content rather than
 * also "none of it", and a user's filter relies on that — and release asks this rather than
 * whether `maturity` holds a value: a rating assigned
 * any other way (before the matrix existed, or written straight into the database) is not a
 * declaration the rows can stand behind. An operator's correction sets the rating over the rows
 * and does not answer them.
 */
export function isRatingComplete(rows: MaturityRows | null | undefined, grid: RatingGrid): boolean {
	return ratingFromRows(normalizeMaturityRows(rows, grid)) !== null;
}

/** The notes the rows put on a Work: every row marked at a rung, in the canonical order. */
export function notesFromRows(rows: MaturityRows): ContentNote[] {
	return RATING_ROWS.filter((row) => {
		const level = rows[row.note];
		return level !== undefined && level !== "none";
	}).map((row) => row.note);
}

/**
 * Whether a Work may contain a kind of content, as a user's filter reads it: yes, unless its
 * creator answered that row *None*.
 *
 * 🚨 **An unanswered row counts as containing it.** A user who hides a kind of content relies on
 * the filter, so it must not let through a Work nobody has said is free of it, which is the same
 * allow-list direction `maturityHiddenFrom` takes with the rungs. Release requires every row
 * answered, so this reaches only a Work released before the matrix existed, and the Dashboard tells
 * its creator so.
 */
export function mayContain(rows: MaturityRows | null | undefined, note: ContentNote): boolean {
	return rows?.[note] !== "none";
}

/**
 * How cautious an ANSWER is, including the line above every rung — the order `closestRungLevel`
 * compares a target against.
 *
 * ⚠️ **Separate from `CAUTION`, which is over the ratings alone.** A rating is one of the four
 * `MaturityRating` values and `not-published` is deliberately not one of them; a row answer is a
 * different vocabulary and this is the table that orders it.
 */
const ANSWER_ORDER: Record<RowLevel, number> = {
	none: 0,
	general: 1,
	mature: 2,
	adult: 3,
	"not-published": 4,
};

/**
 * The rung to set a row at when one click answers the whole table — the closest one the row
 * actually reaches at or below `target` (Parker, 2026-10-16: the column heading *sets that
 * rating, or the closest rating*).
 *
 * `target` of `none` answers the row `none` — it is reachable by construction, the one answer
 * a row always takes. Any other `target` reads the row's own rungs for the grid: a row that
 * never reaches the target answers at the highest rung it does reach below it, which is why
 * Adult sets Violence to Explicit on the light grid, and why a row whose only rung is General
 * (language, on the visual grid) answers General when anything higher is asked of it. `general`
 * is reachable on every row, so a target with no reachable rung below it still always has one
 * at `general` — the function never has to invent a rung.
 *
 * ⭐ **The not-published heading answers the sexual content row at the line and every other
 * row at the top of its own column**, which is the same rule read one step further: a row with
 * no line above it has no cell there to reach.
 */
export function closestRungLevel(row: RatingRowDef, grid: RatingGrid, target: RowLevel): RowLevel {
	if (target === "none") return "none";
	if (target === "not-published" && row.notPublished !== undefined) return "not-published";
	const targetOrder = ANSWER_ORDER[target];
	let best: RowLevel = "general";
	for (const level of ["general", "mature", "adult"] as const) {
		if (ANSWER_ORDER[level] > targetOrder) break;
		if (row.rungs[grid][level] !== null) best = level;
	}
	return best;
}

/** How a user has asked to meet each kind of content, whatever a Work's rating. */
export type NoteDisplays = Record<ContentNote, MaturityDisplay>;

/**
 * What a user meets for each kind of content before they have said anything: Show.
 *
 * ⭐ **Show rather than the Mature rung's Blur, because a note is not a rung.** A note may be read
 * by a user's own filter and may never drive a platform default (the wiki's *The Rating
 * Standard*), and a default that covered a Work for what it contains would be exactly that.
 */
export const DEFAULT_NOTE_DISPLAY: MaturityDisplay = "show";

/** A stored map read back with every row present, and anything unreadable at the default. */
export function normalizeNoteDisplays(input: unknown): NoteDisplays {
	const given =
		input != null && typeof input === "object" ? (input as Record<string, unknown>) : {};
	const displays = {} as NoteDisplays;
	for (const row of RATING_ROWS) {
		const value = given[row.note];
		displays[row.note] =
			typeof value === "string" && isMaturityDisplay(value) ? value : DEFAULT_NOTE_DISPLAY;
	}
	return displays;
}

export const CONTENT_NOTE_VALUES: readonly string[] = CONTENT_NOTES.map((n) => n.value);

export function isContentNote(value: string): value is ContentNote {
	return CONTENT_NOTE_VALUES.includes(value);
}

/** Human label for a stored note; falls back to the code for forward compatibility. */
export function contentNoteLabel(value: string): string {
	return CONTENT_NOTES.find((n) => n.value === value)?.label ?? value;
}

/**
 * Keep only notes this build knows, in the canonical order.
 *
 * Order matters because the notes are rendered as a list a user scans, and a set that
 * reorders itself between saves reads as a change that was not made. Unknown values are
 * dropped rather than kept, since a note nothing can label is a note nobody can read.
 */
export function normalizeContentNotes(values: readonly string[]): ContentNote[] {
	const wanted = new Set(values);
	return CONTENT_NOTES.filter((n) => wanted.has(n.value)).map((n) => n.value);
}

/**
 * Who set the rating a Work currently carries.
 *
 * `null` means nobody has — the Work is `unrated` and untouched. The distinction between
 * `creator` and `operator` is what makes a correction hold: while a rating is `operator`-set,
 * its creator may raise it but not lower it, and lowering it takes an appeal.
 */
export type MaturitySource = "creator" | "operator";

/** A creator's appeal against an operator's correction. */
export type RatingAppealStatus = "open" | "granted" | "upheld";

export const RATING_APPEAL_STATUSES: readonly RatingAppealStatus[] = ["open", "granted", "upheld"];

/**
 * A creator's appeal against an operator's removal of their Work at the not-published line.
 *
 * ⭐ **The same three states as a rating appeal under a name that says what it is about**,
 * because the two are decided the same way: an operator grants it (here, restoring the Work)
 * or upholds it with an answer the creator reads. A second enum with the same values would be
 * two vocabularies that can drift.
 */
export type NotPublishedAppealStatus = RatingAppealStatus;

/** Free-text bounds, enforced identically at the API boundary and in the UI. */
export const RATING_APPEAL_STATEMENT_MAX = 2000;
export const RATING_NOTE_MAX = 1000;
