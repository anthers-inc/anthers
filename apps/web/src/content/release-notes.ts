// SPDX-License-Identifier: Apache-2.0
//
// The public release notes — one entry per calver release, newest first, each written
// by the public-pass layer rather than copied from anything mechanical.
//
// ⏳ **This file is a way station.** The settled direction (Parker, 2026-09-03) is that
// content moves into the public vault and reaches the site through the exporter, so
// **do not invest in the shape of this TypeScript module, and do not add a field the
// exporter would have to reproduce.** An entry is: a version, a date, a short prose
// lede, and grouped bullets.
//
// The two layers, and the boundary between them:
//
// - The **raw release notes** — every change between two tags, one line per squash
//   commit, exact and unedited — are generated at promote time and published as the
//   GitHub release on the tag (`scripts/release-notes.sh`). They are the audit trail.
//   **Never edit them to match this file, and never derive this file from them
//   mechanically** — the pass is a person's judgment, which is the point of having one.
// - **This module is that judgment's output**: the user-facing entries, grouped into
//   arcs rather than commits, filtered of what a user cannot see (test machinery,
//   contributor tooling, internal rewrites), in Anthers' public voice.
//
// # The rules an entry has to follow
//
// 1. 🚨 **An entry names what a user or a creator can see, do, or be affected by.**
//    Contributor-facing mechanics are filtered on purpose: a release-notes page that
//    lists pre-push hooks trains a user to skim. Doubtful things go in with honest
//    scope, because silent omission is the page's failure mode — the raw list stays one
//    click away on the release.
// 2. **Group commits into arcs, one entry per arc.** The three Books tools are one
//    compliance story, not three rows. Order arcs by user weight, most consequential
//    first.
// 3. **Past tense, plain declarative.** The page's whole subject is the past, and it is
//    the one page where describing a shipped thing plainly is the honest mode. Nothing
//    here announces; an entry that sells is an entry to rewrite.
// 4. **Money figures are interpolated, never typed.** If an entry must name a number the
//    model derives, the scenario lives in `packages/shared/src/scenarios.ts` and the entry
//    interpolates the constant, so a dial that moves updates the note with it.
// 5. **The voice is the vault's public voice** — `82.01 How Anthers Talks About Itself`
//    in `wiki-anthers/80-89 Development/82 Brand/` governs claims and vocabulary
//    (Work, Post, Library, Badge, gate, Public Access, Review, time). The pass is
//    captured as the `anthers-release-notes` skill, which walks the whole procedure.
//
// # Where an entry is written
//
// 🚨 **The entry rides the version bump's PR, before the promote.** `release-notes-audit.ts`
// runs as the first step of CI's deploy job and refuses a release whose version has no
// entry here, so a promote without its notes cannot deploy. `scripts/promote.ts` composes
// the new entry (and backfills any the audit finds missing — silently dropped releases are
// the page's failure mode) onto the bump branch, so the version, its entry, and its
// deployment all arrive together.

/**
 * One release. `lede` is the one-sentence frame under the version heading; each bullet
 * in `entries` is one arc, named by what it did for a user or a creator.
 */
export interface ReleaseNotesEntry {
	/** The calver version, matching the git tag the deploy job applies (`2026.10.0`). */
	version: string;
	/** The release date, ISO `YYYY-MM-DD`. */
	date: string;
	/** One short sentence framing the release. Not a summary of the bullets. */
	lede: string;
	/** One arc per bullet: what a user or creator can now do, see, or no longer hits. */
	entries: string[];
}

/**
 * Every release, newest first. A new release lands at the top with its entry written by
 * the public-pass skill — never pasted from the GitHub release.
 */
export const RELEASE_NOTES: ReleaseNotesEntry[] = [
	{
		version: "2026.12.9",
		date: "2026-12-18",
		lede: "Work media edits, parental time limits, storage readings, refunds, Badges, checkout, and profile layout editing each received fixes, while every page began loading less JavaScript.",
		entries: [
			"The web app now builds with React's production files and no longer sends the browser the server-only cryptography library used to fingerprint badge artwork, so every page loads less JavaScript and React's development warnings are gone.",
			"The notice that warns when an account's identity server is not answering no longer appears after a false timeout, and once shown it clears itself within a minute after the server answers again.",
			"A daily limit a parent sets on one kind of media, such as games, now counts only time spent on that kind across every creator, and still applies to a Work whose creator's account is gone, instead of counting unrelated media from one creator or missing it entirely.",
			"A refund settlement now saves the purchase status, the creator's recovery record, the refund receipt, and the charitable ledger's shortfall together, so a failure partway through rolls back and a retry completes the refund instead of leaving records missing.",
			"A Badge checkout that started in one month and completed in the next now records the charge, the Badge holding, and the creator's credit under the month it completed, instead of stamping them across two months or leaving the charge unsettled.",
			"Editing a Work's media now keeps its records and files in step: an image Work's thumbnail follows its gallery's first image through appends, reorders, removals, and replacements; removing an unpublished Work's media clears its previews, caption tracks, and version history with their files; and deleting an asset removes its file unless an archived version keeps it.",
			"Replacing a Work's source when the Work also has downloadable assets or a hosted browser build now keeps the retired source original in the Work's version history instead of discarding it.",
			"When a cart changes while a Checkout Session is being created, the cart page now discards the older response and shows only the session for the current cart, so a buyer cannot see or confirm a Checkout Session for contents or prices that already changed.",
			"Storage readings now stay in step with what a creator holds: files that drop to zero during a cycle update that month's reading to zero, and a creator with both comics and books no longer has the shared rendered-page storage counted twice, so allowance readings and at-cost storage charges match the files kept.",
			"When a Post's scheduled date is cleared or moved just as its publish time arrives, the scheduled-publish sweep now leaves the newer state alone: an unscheduled Post stays a draft, and a rescheduled Post keeps its new date.",
			"A partial save that repeats a Work's or Post's current title no longer replaces a hand-chosen slug with one derived from the title, and no longer adds a slug change to a Post's edit history.",
			"An anonymous view through an embed now earns Time Pool credit for the Work's creator and counts against the sharer's relay allowance, as the same share link opened on Anthers already did.",
			"When a tax-code update for a creator's support line or Badge fails at Stripe, Anthers now leaves it pending and tries again on the next sync, instead of marking it updated locally while Stripe still holds the older code.",
			"A creator's profile layout editor now shows each block in the same box, height, and fill as the saved page, and no longer caps or scrolls content inside the preview, so a layout looks the same while it is being arranged as it does after saving.",
			"The issue-report page and the Creator Terms now point to contact@anthers.org.",
			"A Post with no body now writes its public record without an empty content field, so a Post that only points at Works no longer claims to carry writing.",
		],
	},
	{
		version: "2026.12.8",
		date: "2026-12-17",
		lede: "Work privacy, Badge support, and creator pay each received a fix, while creator profile layouts gained fixed grid positions and the admin app gained the operator side of system health.",
		entries: [
			"Section manifests, captions, panel geometry, transcoding status, cloud saves, and play links now follow the Work page's visibility rules: a private Work stays out of reach to everyone but its owner, a suspended creator's Work is absent to everyone except its owner and buyers who already own it, and withdrawn buyers keep their access.",
			"Build files now serve only for a released Work from an active creator, and only while the Work is neither quarantined nor taken down.",
			"A Badge purchase whose completion failed after the charge now finishes when Stripe redelivers the payment event, so the buyer receives the Badge holding, the recurring support line, and the next renewal's day-exact reduction instead of a charge that granted no Badge.",
			"Settling a supporter's month no longer reverses a creator's physical-sale credit when the buyer also has a supporter month in the same cycle, so a physical sale's credit stays with the creator until its own payout rule releases it.",
			"Lowering a creator Badge mid-month keeps the higher Badge and its gates through the cycle already paid for, then moves to the lower rung when the next cycle begins.",
			"A Work with a hosted browser build keeps its prose, lyrics, embed link, and play path on a creator's Catalog, Project pages, Post embeds, and the Library, and a build that needs cross-origin isolation opens its play page from those listings. A household time limit now withholds those contents on the listings too, as it already did on the Work page.",
			"A creator's profile layout now keeps each block at the grid position the creator gave it: shrinking a block leaves the space beside it empty instead of pulling later blocks up, dragging a block into a smaller gap shrinks it to fit, and dragging a block to the empty end slot starts a new row.",
			"The admin app's Infrastructure page now shows the operator side of system health: database and job-queue probe timings, memory against its alarm line, per-queue depth counts, tracked error issues, and the status record with uptime history, the outside heartbeat, and incidents. Its Current Health verdict combines those readings.",
		],
	},
	{
		version: "2026.12.7",
		date: "2026-12-16",
		lede: "ATProto connections now last longer and return to sign-in when they end, while creator profile editing and the Creator side's navigation became simpler.",
		entries: [
			"Anthers now authenticates its ATProto connection to the identity server with a key of its own, so an account can stay connected for up to two years instead of signing in again every two weeks. Existing connections sign in once more after this release as the connection switches to the new key.",
			"When an account's ATProto session expires or the identity server revokes a permission, Anthers now signs the account out so the next visit goes through sign-in and asks for the permission again. The warning banner remains for a grant that does not cover what Anthers writes while the session itself is still valid.",
			"A creator's profile identity block opens display name, bio, website, and location together from one pencil beside the display name and saves only the fields that changed. The profile layout button is now Customize Layout, plus buttons in empty grid rows and trailing space add a block in that space, and blocks drag above, below, or onto either side of another block or into an empty slot.",
			"The Creator side's sidebar lists Profile, Projects, Works, Posts, Admin, and Settings as peers above a persistent divider, matching the User side, and each page's subpages, filters, and settings sections appear below it. Admin is a top-level page that opens Payments, with Payments, Orders, and Analytics shown below the divider while an Admin page is open.",
		],
	},
	{
		version: "2026.12.6",
		date: "2026-12-15",
		lede: "A creator's profile page became a layout the creator arranges from Anthers blocks, and the signed-in site gained a phone layout and a visual pass.",
		entries: [
			"A creator's profile page is now a layout the creator arranges on a twelve-column grid. Header image, avatar, and identity stay required and movable; Content List, Text, Work Embed, Work and Project Preview, Badges, Credits, and media players are optional. A layout exports and imports as a preset, a background takes an image, overlay, blur, and opacity, and legacy tab links open as focused views.",
			"A shared profile's link preview card now carries the profile's own details beside its banner and portrait: display name, handle, follower count, bio, website, location, and member-since line, set in the brand's fonts. A creator with neither picture still gets a card made from those facts.",
			"The signed-in site has a phone layout now: the drawer toggle sits in the header, the User/Creator switch moves into the drawer, search and the owner's View As control appear on phones, onboarding checklists fold by default, the Work editor's media stage can grow taller than 16:9, and a post's owner actions stack under its title.",
			"The signed-in shell and pages were rebuilt on shared daisyUI pieces: a masthead header, menu-based sidebar sections with a growth-ring mark on the selected row, tile skeletons across Library and Discovery, joined pagination, boxed Work tabs, avatars on cards, indicator counts on the cart and bell, and ringed Settings cards. Settings, Support, Notifications, and Purchases carry the same masthead.",
			"Work, Post, Project, Creator profile, and Cart pages now draw layout-shaped skeletons while loading, so the page keeps its shape when content arrives. Work and profile tabs fade and rise on switch, the reply form opens and closes with a measured collapse, new comments and replies land with an entrance, and the setup checklist animates its card swap, progress bar, and completed rows.",
			"Common actions acknowledge themselves with one short beat: a saved bookmark, a cast vote, Follow settling into Following, and the cart and bell counts tick on change, and they stay still on load and under reduced motion. The Sticker picker settles open beneath its trigger, and a given Sticker plays one confirmation beat on its outline.",
			"Discovery's refresh arrow spins while the feed loads, and an order now draws its Ordered, Shipped, and Delivered milestones from its dates. The Analytics overview's four figures sit in one stats group, and the analytics timeseries merged both sources on the same UTC day instead of splitting a shared day into two rows and a two-digit year label.",
			"The For Creators page was brought up to date with the current product: every Work type, hosted browser builds and Time Pool minutes for public games, recommendation-only reviews, creator-side tools, and the Time Pool and Sticker budget split. Its copy and layout were tightened for desktop and phone, and the badge table lost a duplicate column.",
			"The retired Studio name is gone from user-facing copy. Publish and payout warnings, the Badge maker's Work links, the upload note, receipt-email footers, payout and ATProto refusals, collaboration notifications, and the Creator Guide's screenshot names now say Creator Settings, Creator Payments, the Creator side, and Creator pages.",
		],
	},
	{
		version: "2026.12.5",
		date: "2026-12-07",
		lede: "The Creator side's money pages were rebuilt around where each dollar stands and the window a creator chose, and Discovery's preset chips became three dropdowns.",
		entries: [
			"Payments is a money dashboard now. The Payout Flow runs from Stripe status through the available balance, the pending balance, and the hold at Anthers, and each currency keeps its own amount. Pending money names when Stripe next expects some of it to clear, the hold states what support and physical goods wait for, and a digital sale with no completed transfer appears as a warning inside the hold.",
			"Earnings asks one question at a time: a scope of this cycle, quarter, year, or lifetime, a grain for the chart from daily to yearly, and a breakdown by source or by Work. Every scope but lifetime compares its window with the equivalent one before it. By Work gives each Work its thumbnail, public link, and Time Pool, sales, and total, and attention is drawn as its own labeled bar beside the money.",
			"Lifetime money movement reads as two groups, never added together. Support and physical goods keep the ledger's earned, held, transferred, and recovered figures, while digital and service sales report their own four: ever completed, transfer recorded, awaiting transfer, and refunded or disputed. A digital sale lives on its purchase rather than the ledger, so no single lifetime total is claimed.",
			"Analytics lost its Revenue card, because money belongs on Payments. Its period reads as this cycle, three, six, or twelve cycles, and Popular Works is ranked by the server and sorts by Minutes, Earnings, or Views, where minutes count the attention a Work drew rather than the times its page opened.",
			"Discovery exchanged its preset chips for three dropdowns: From, Window, and Order. From and Order explain each choice, From adds My Subscriptions, Window adds This Month and This Year and now means the calendar period rather than a rolling count of hours, and Order adds True Shuffle. An old link opens on the nearest choice, and a saved preset still exists, though no page draws the chip row now.",
			"The Creator side's sidebar is a tree now: Projects, Works, and Posts lead, Admin holds Payments, Orders, and Analytics, and Settings closes the list. A page's own second level draws under its row, so a listing's filters hang from the listing they filter and the settings sections hang from Settings.",
		],
	},
	{
		version: "2026.12.4",
		date: "2026-12-05",
		lede: "A creator's earnings now name the Work behind each Time Pool dollar and each sale, and the wiki is reachable from the signed-in top bar.",
		entries: [
			"A creator's earnings card on Analytics and Payments now divides the Time Pool and sales by Work, so each Work's own earnings are visible instead of only the creator's total. The Time Pool's Public Access seconds are recorded per Work as the month is estimated and again when it settles, and the rows add up to the pool the creator was credited.",
			"A Work deleted after settlement keeps its row, seconds that named no Work keep their own line, and Badges and Stickers stay in the source table because they support the creator rather than a single Work. The Sales column covers the sale credits the card already reports, which are physical goods; a digital purchase pays out at checkout and is not one of them.",
			"The wiki now sits behind a Help menu in the signed-in top bar, so a user can reach its pages from anywhere in the app.",
			"The Creator side's Works table uses one set of status chips across its rows, a Work's media variants explain themselves on hover, and a tab header's subtitle uses the content width instead of wrapping early.",
			"Operators can send a one-off email to a named group of accounts from the admin app, and the send reports its progress and result beside the message being composed.",
		],
	},
	{
		version: "2026.12.3",
		date: "2026-12-03",
		lede: "The admin app now states what each read returned, acts only on the subject an operator chose, and keeps the evidence behind each decision.",
		entries: [
			"A reported Work no longer offers the account controls, and a Work's id cannot reach the suspension route: the queue branches on whether its subject is content, an account, or a Work. Every moderation and legal-hold row action names the comment, Work, account, or hold it acts on, and a hold or quarantine resolves its subject before the write. A custom hold date covers the whole day it names.",
			"Closing an abuse report requires a note, and the closed card names who closed it, when, and why. A rights request's answer can be sent only from a review naming its recipient and consequence, and a one-word reply to a deleted account is refused. Lifting a suspension or a legal hold requires a note.",
			"A rating appeal shows the Work's notes, its current rating, and the correction being contested, so upholding or reversing is decided on the Work. A disputed charge is ordered by its evidence deadline, with days left and overdue computed at read time, and the evidence a submission carried stays readable from its receipt.",
			"The admin queues and records now say when a read failed: the failure and a Retry appear with no empty list, zeroed figure, or all-clear behind it, and a failed refresh keeps the last good answer under the time it arrived. An action that cannot be taken back stays closed while its read is stale.",
			"A queue that stops at a row cap now states its total and the cap: the moderation queue, rating appeals, issue reports, abuse reports, and the people list. Home's cards read the same totals, so a list that ends no longer reads as the whole queue.",
			"Home opens with the past-due deadlines and only the queues that hold something, in priority order, with the confirmed-empty ones named in one healthy line. Each queue read carries its own failure and retry, so one endpoint that fails no longer blanks the page or hides a neighbour.",
			"The admin app works at a phone's width: the rail is a drawer that holds focus and closes on Escape, each route retitles the tab and moves focus, a skip link reaches the content, and secondary text clears the measured contrast in both themes. The sign-in code step takes focus and can be requested again after the server's minute.",
			"Granting or removing super-admin, deactivating an account, and changing its address all go through one review, with cancel returning focus to the row. Creating an account and delivering its invitation are reported separately, and the audit list states its bound and the zone it reads. The user directory keeps its search and page in the URL.",
			"Books gained a recurring-work ledger: each filing and close has an occurrence per period, a completed one clears from Home, and a missed one stays. The close package gives one readiness verdict and never passes a control it cannot check, a completed period can be reopened as an audited reversal, and a terminal completion requires its confirmation number.",
			"The sales-tax worksheet follows the period named in its URL and never shows another period's figures, and an empty period renders a complete zero worksheet. The financial plan editor marks its share fields as percentages, saves each row on its own, and guards an unsaved draft against tab close and in-app navigation.",
			"Jobs and Services opens with a health verdict built from the jobs, preservation, and resources reads, names the section that holds each failure, and its Refresh reloads all three. The ATProto records page keeps its rows, receipts, and drafts mounted through a refresh, prefills a correction from the row's record, and sends only the fields that changed.",
			"Failed Mail shows the delivery event instead of a blanket Unsent, counts repeat addresses, and names the ledger reference and account. The Email Library groups its templates, gives each preview an explicit expand control, and puts a test send's progress and result in a live status.",
			"The Badge Maker's Noun Project blocklist has a Moderation surface of its own. An add reports the local write separately from the vendor push, a partial push says it is incomplete, and a removal names the kind and value while saying the vendor's copy is unchanged.",
		],
	},
	{
		version: "2026.12.2",
		date: "2026-12-02",
		lede: "A creator whose identity Anthers hosts keeps publishing when the permission they gave cannot be renewed.",
		entries: [
			"When a hosted creator's permission to publish could not be renewed, their listings stopped updating even though Anthers held a working session for the same account. Anthers writes through that session when the server that granted the permission cannot be reached, and a permission a creator takes back still stops it.",
		],
	},
	{
		version: "2026.12.1",
		date: "2026-12-02",
		lede: "Anthers' identity server now runs on the atproto Spaces public beta, and a creator's earnings break down by where the money came from.",
		entries: [
			"Anthers' identity server moved onto the atproto Spaces public beta, and every hosted identity moved with it: its public repository, its spaces, its blobs, and each space's policy and members, read back and compared before the old server was retired. The app now writes and reads space addresses in the beta's form.",
			"A creator's lifetime earnings on the money card break down by where the money came from: Badges, the Time Pool, Stickers, and Sales, each with its own earned, recovered, held, and transferred figures. Earned minus recovered equals held plus transferred, so a held Time Pool dollar reads as what it is rather than as an unexplained total.",
			"A support receipt for the first renewal after a mid-month Badge start now names the amount the line was discounted from and why, so a reduced charge reads as a reduction rather than as the Badge's new price.",
			"Checkout starts reading a signed-in user's saved billing address, and loading the payment fields, as soon as that user arrives with a cart, so the billing fields wait on the checkout session alone.",
		],
	},
	{
		version: "2026.12.0",
		date: "2026-12-01",
		lede: "Several creators can now own one Project, Projects nest and sell as bundles, a Work can run a sale, and Settings was rebuilt to work on a phone.",
		entries: [
			"A Project can now be owned by several creators the way a Work can. One creator publishes it and the others accept an invitation; every owner edits it and adds their own Works and posts, each can leave, and the publisher role moves when its holder asks and the target accepts. A co-owned Project hands to its oldest co-owner when the publisher's account is deleted, and its images stay with it.",
			"Projects nest inside one another, as deep as a creator likes. A Project holding others shows how many it holds, an empty one says what it is, and a Project that holds others keeps a page of its own.",
			"A Project can be sold as a bundle: one price for the Works it holds, offered on the Project page and in the cart, and a buyer who already owns some of them pays the difference rather than the full price. The sale refuses a price above the Works' list prices, and the card names the savings.",
			"A Work can run a temporary sale: a percentage off every positive price in its Access table between two dates, so a supporter's rung stays proportionally cheaper. The Work page strikes the list price through, every checkout path charges the sale price, and the Access dialog's Sales tab previews the sale price and take-home, refusing overlapping windows and a discount under the card minimum.",
			"Settings lists its sections in the rail and works the same on a phone, a search result opens the card it names rather than the top of its tab, and the account menu stays on every signed-in page with a sign-out that checks. A read that failed says so instead of looking empty, and support, purchase, and activity records moved to the pages that own them. Payments is where a creator reads earnings.",
			"Secondary Settings copy clears 4.5:1 contrast on all eight themes, notification and purchase-row controls reach 44 pixels, and wide tables scroll inside their cards rather than the page. Time Pool detail fits a phone, activity days answer a keyboard, a dependent control explains why it is off, and guidance sits beside the decision it belongs to.",
			"Badges lead with the support given and the next charge. A renewal that falls on the first of the month is billed correctly, a refused cancellation or resumption says why, and a Work keeps its Badge gates when the access dialog opens rather than writing the loss back on save.",
			"Saved audio opens in a Spoken Word lens on the Library and in Discovery: a saved Project opens as a whole show, its episodes group under it, and standalone audio Works stand alone. The lens carries continue listening, episode order, and local played and in-progress state, and a book or podcast episode's description chapters work as chapters.",
			"Parental controls clear their PIN after each authorized change, keep a rule when its list changes direction, name each rule in plain words, and report a turn-off that failed instead of closing as if it worked.",
			"Adult access is activated explicitly, and a proof that fails stays on the page with what went wrong rather than returning to the start.",
			"The ATProto card carries explicit states and current reads, and one confirmed disconnection now applies across Settings rather than being confirmed twice. A packaged app grants publishing permission through the shell's browser handoff, and a failure on an identity or a recovery key no longer says which kind of failure it was.",
			"Every collaboration invitation, for a Work, a Project or a Badge, arrives in one inbox instead of a separate list in each tab.",
			"Deleting an account requires a fresh acknowledgment of what it does, taken at the moment of the request rather than remembered from earlier in the session.",
			"The About page states what the 501(c)(3) recognition makes true: the limits the Articles set, what the determination letter added, the deductibility of a gift beside the fact that monthly support is not one, the Form 990-series return and its first due date, and the gaps that remain.",
		],
	},
	{
		version: "2026.11.20",
		date: "2026-11-20",
		lede: "A Work, a post, and a profile now carry their own words for a visitor who runs no JavaScript, and the payment fields are legible in both themes.",
		entries: [
			"Without JavaScript, a Work, a post, and a profile now carry their own words: the title, the description, a post's body, and a profile's bio arrive in the document instead of the application's empty shell. The same gates decide what is present, so a withdrawn or Adult Work, a draft post, and a suspended creator's profile stay absent.",
			"The payment fields in checkout, in the subscription dialog, and in payment settings now sit on their own surface with a border, so each field stands out from the surface around it in both themes. The dark theme gets its own field colors, and the fields repaint when the theme changes rather than keeping the colors they had when the page loaded.",
			"The panel over a locked Work now names a Work in its heading and in its invitation to support the creator, rather than calling it a post.",
		],
	},
	{
		version: "2026.11.19",
		date: "2026-11-18",
		lede: "Checkout's card and address fields take their colors from the theme again, and a feed's hover preview can be scrubbed to any point.",
		entries: [
			"The card and address fields in checkout take their colors from the theme around them again. They were still styled with variables the theme no longer defines, so on the light theme the fields came out dark green with dark green text, and on the dark theme cream with cream labels. The elements now take the theme's own colors.",
			"A feed tile's hover preview carries a slim strip along its bottom. The strip shows how far the preview has run and seeks on click or drag, for video and audio Works alike, and it holds the pointer when a drag leaves the tile, so the preview does not disappear mid-gesture.",
			"Anthers' copy now says user rather than reader wherever the word named a person, across the app's text, the FAQ, the comparison page, the email that tells a creator what sold, and these release notes. A user is every account; a creator is the subset that publishes, and reader stays only where it names a thing that reads, as in a screen reader or an ebook reader.",
			"The credits editor's link to the credits policy now opens the page under Credits & Collaborators rather than an address it had left behind.",
		],
	},
	{
		version: "2026.11.18",
		date: "2026-11-14",
		lede: "A user touring the app and a creator building a catalog now each meet a checklist that follows what the account has done rather than what was clicked.",
		entries: [
			"Discovery carries a user's orientation card called Getting Around Anthers, with four things to try: follow a creator, save a Work or a post to the Library, give a profile a picture and a line, and open the Creator side to make something. A row is answered by what the account has done, not by a click; the card leaves once every row is answered, and I know my way around puts it away for good.",
			"The Creator side's Works page carries the creator's checklist in its lower-right corner rather than across the top, in two phases. Until the ATProto creator permissions and Stripe Payout Setup are complete it is those two rows, which cannot be dismissed; once both are answered the same card becomes Creator First Steps: a picture and a line, a first Work, a release, a first post, and Badges.",
			"Each checklist links to the wiki walkthrough that covers the whole sequence, Your First Visit for a user and Releasing Your First Work for a creator, in the required phase as well as the follow-up one. The card is the short form of the same path.",
			"The credits editor's link to the credits policy now opens the page where crediting a Work lives, after that page moved to the credits section of the wiki.",
		],
	},
	{
		version: "2026.11.17",
		date: "2026-11-14",
		lede: "A Work can now be owned by several creators, and a sale of a co-owned Work is divided evenly among its owners.",
		entries: [
			"A Work can now be owned by several creators. One creator holds the publisher role and the others accept an invitation; the Work stays with the publisher and appears on an invitee's profile and on their Creator side only once the invitation is accepted. Every owner edits the Work, and each can remove only themselves.",
			"A completed sale of a co-owned Work is divided evenly across its owners. Each owner is paid, credited on a physical sale, reversed on a refund, and netted in a dispute on their own slice, and sale and refund receipts are per owner. A later ownership change does not rewrite a sale that already completed.",
			"The Time Pool divides a co-owned Work's credited time evenly across its owners, so the pool's total is unchanged and each owner is credited their share. A settled cycle keeps its rows when ownership changes later.",
			"The publisher role is not a rank: a two-step handover moves it when the current publisher asks and the target accepts.",
			"The owners appear wherever the Work names a creator: cards, feed tiles, the Work's byline, the profile grid, and the Library carry a combo avatar of every owner, and the Creator editor carries a Collaborators panel with the publisher chip and Make publisher. Work invitations sit in Creator Settings' Collabs tab beside Badge invitations.",
			"A co-owned Work can only be gated on a Badge that another creator also owns. The server refuses a gate on a Badge only the publisher owns, and a direct price remains available and splits across the owners like any other sale.",
			"Deleting an account hands a co-owned Work to its oldest accepted co-owner rather than deleting or withdrawing it, and the deletion preview names that outcome.",
			"A physical good's gallery images are part of the Work's media now, so they follow the Work's media wherever it is moved or removed, and they count against the publisher's storage; a storefront's pictures are no longer left behind pointing at a file that is gone.",
		],
	},
	{
		version: "2026.11.16",
		date: "2026-11-14",
		lede: "A Badge can now be owned by several creators, and a post, comment, or reply can carry a spoiler that stays hidden until a user opens it.",
		entries: [
			"A Badge can now be co-owned by several creators. One creator publishes it and the others accept an invitation; the Badge stays on the publisher's page until an invitation is accepted, and a pending invitation gives the invitee nothing until then. Every owner edits the Badge.",
			"A supporter's held Collab Badge clears every owner's gates. The first month and each renewal split evenly across the owners in whole cents, and the checkout line names every owner.",
			"The publisher role is not a rank: an owner can leave once none of their Works still gates on the Badge, and a two-step handover moves the role when the current publisher asks and the target accepts.",
			"The Badges surfaces carry the shared ownership: a combo avatar and collaborators list on the Badge, a Collab Badges section on each co-owner's profile, a Collaborators tab in the Badge Maker, a shared-support line in checkout, and invitations and handover requests in Creator Settings' Collabs tab.",
			"Posts, comments, and replies can hide a run of words as a spoiler with double pipes around it. The words are blurred behind a control labeled Spoiler until a user opens it. A post's feed excerpt and link preview leave the hidden words out, and a hashtag inside one does not become a tag. This is a reading convention, not access control; the words remain in the served text.",
			"The Bookshelf draws every book as a titled spine with its title running down the binding, and packs the spines onto shelf boards whose labels come from the books on that row. A book's thickness, height, and shade come from a stable hash, so a shelf keeps its shape between visits.",
			"The video player's play button shows a spinner while it waits for a picture, its controls sit twelve pixels above the bottom edge, and the settings menu opens at full height rather than scrolling inside a one-line box.",
			"The nineteen standing pages now carry their words in the served document as well as in the bundle, so a reader service, an archiver, or an agent that does not run JavaScript gets the prose instead of an empty shell. Work pages, posts, and creator profiles still answer with the app shell, because their words come from an API read.",
			"The thumbnail frame picker has its own play control, time readout, and scrubber, so dragging it while the video is paused repaints the frame the creator lands on rather than leaving the previous picture on screen.",
			"Choosing Use This Frame no longer holds the request open while the frame is decoded. The page follows the extraction and shows the frame, or the failure, when it settles.",
			"Creator Settings now lists its sections in the sidebar below the Creator navigation instead of in a row of tabs across the page, and the Collabs tab sits there with the others.",
			"The sidebar filters explain themselves: Lenses, Types, and Tags on the user side and Search and Types on the creator side carry the same hoverable tips Access already had, and Work Type is now Types on both sides.",
		],
	},
	{
		version: "2026.11.15",
		date: "2026-11-13",
		lede: "The signed-in app now tells a user plainly that Anthers is in alpha and where to write when something is rough, and the admin app now carries a directory of every account.",
		entries: [
			"The signed-in app carries a thin notice above its top bar that says Anthers is in alpha and gives the address to write to when something is rough. It stays until the user closes it, and that choice is kept in the browser. It does not appear signed out.",
			"Dialog boxes in the signed-in app now paint above the top bar rather than under it, so a dialog's close button is not covered by the header.",
			"The admin app has a Users directory: every account, newest first and fifty to a page, searchable by name, handle, email address, or account number. Each row carries the address and whether it is verified, creator standing, the join date, and the state (active, suspended, or deletion pending), with links to the account's moderation record and profile. The screen is read-only.",
			"The admin Home now leads with the queues waiting on somebody and puts Deadlines and Dispute Standing at the bottom.",
			"The four dark themes now sit on a darker, less saturated ground, with cards and the sidebar left as they were so they stand out more against it. The light themes are unchanged.",
			"An email that Resend suppresses because the address is on its suppression list is now recorded as a final outcome rather than as still in flight. The admin app's Failed Mail list labels it Suppressed by Resend and stops waiting on it.",
		],
	},
	{
		version: "2026.11.14",
		date: "2026-11-13",
		lede: "A physical good's thumbnail now loads on the cards that show it, and the sidebar keeps its open or closed state across the signed-in areas.",
		entries: [
			"The feed, post tiles, and link previews now carry a physical good's thumbnail as an address the browser can fetch, so the card shows the picture rather than a broken image. A physical listing saved from now on stores that address rather than the bare key behind it.",
			"The sidebar's open or closed state now survives the move between a Work and the Library, Discovery, or Settings. The signed-in areas build their own shell, so the choice used to reset on the way from one to the other, and it now lives above all of them. A window too narrow to sit beside the page still collapses the sidebar, and widening does not reopen it; only the toggle does.",
		],
	},
	{
		version: "2026.11.13",
		date: "2026-11-13",
		lede: "A saved card and billing address now follow a supporter from checkout to settings, and a monthly support receipt names who received the money.",
		entries: [
			"Every purchase now creates or reuses a Stripe customer, saves the billing address from that purchase for the next checkout, and offers to save the card. A one-time purchase keeps a card only when the buyer ticks the box, while a recurring Badge keeps the card its renewal needs. Account settings shows the saved card and address and links card changes to Stripe's payment-method page.",
			"The Privacy Policy describes the Stripe customer record that every purchase now creates, the saved card and billing address, and their deletion. Deleting an account now deletes the customer record and the cards saved to it, rather than only clearing the saved address.",
			"The cart collects the billing address through Stripe's US-only address element, and shows a delivery address only when the cart holds a physical good. The monthly support card step uses the payment element and shows the first invoice's tax-inclusive amount.",
			"A trial invoice that charges nothing no longer sends a support receipt, and a receipt for support that reached only Anthers names Anthers rather than showing an empty list.",
			"A Badge whose completed checkout never created its recurring subscription can be repaired from the original charge. The repair attaches the card, saves its billing address, and reduces the first renewal by the days before the Badge began, so the supporter is not charged twice for the same month.",
			"The theme picker moved into the signed-in topbar, and the cart and notification bell stay visible beside it.",
			"The supporters page is retired, along with the setting that listed supporters on a profile. The pages and emails that named it no longer do.",
		],
	},
	{
		version: "2026.11.12",
		date: "2026-11-12",
		lede: "A minute counts only where there is something of the Work to spend it with, and a supporter's month reads from one Badges grid with the Time Pool on a tab of its own.",
		entries: [
			"Time spent on a download-only Work's page no longer counts as time with the Work. A game or software Work with only a downloadable file shows a download card where a player would sit, so a minute there is a visit, not time with the Work. No time is recorded and nothing reaches the Time Pool. Timed records already written for those pages were removed, so Activity Details no longer lists them.",
			"The Badges settings tab is one collection now: a grid of every Badge the account carries with Anthers always present, an All Badges view, a Badge Details section, and a rolling five-month record that separates amounts paid from estimates and names any prorate credit.",
			"The Time Pool has a tab of its own below Purchases, carrying the pool's by-time and Sticker-directed halves. Activity Details follows the month selected in the Time Pool card above it.",
			"The Discord card in Account settings leads with the connection: the title row carries the state, Member and Creator chips show the roles the account holds, and the separate success alert is gone. A linked account carries no further explanation, and the unlinked card keeps the invitation to join and one Connect action.",
		],
	},
	{
		version: "2026.11.11",
		date: "2026-11-11",
		lede: "Discovery's stream leaves out a Work or a Creator a user asked it not to show, a Work's Reviews tab sets a user's own verdict apart from everyone else's, and the settings that read a supporter's month total every column and show the next cycle's charge.",
		entries: [
			"The two Don't Show rows on a Discovery tile write to lists of the user's own, one for Works and one for Creators, and Settings → Content & Safety shows both with a control to put anything back. The scope is the stream: Discovery and My Network stop listing what a user hid, while search, the Catalog, a creator's page, a Work itself, and the Library leave it alone, because a hide is not a block.",
			"A Work's Reviews tab is two sections now. Your Review is one card that states why a review cannot be written yet, opens for a new one, or holds the one a user wrote and can manage; Other Reviews carries the summary, the controls and everyone else's. The card keeps the composer's height in every mode, so a review landing replaces it in place, and pressing play opens the composer without a reload.",
			"The saved payment method in Account settings is collected in one Stripe form now, its card and billing address together, so the ZIP is typed once and the address attaches as the card is confirmed. A save with no address is refused and the card detached rather than half an object kept.",
			"The Badges settings tab shows the one rung a supporter holds rather than the whole ladder, totals every column of the Where Your Month Went table, and previews the next cycle's charges after the second-month reduction; creator earnings stay in Creator Settings. The cards for Badges held from creators are titled Your Badges from Creators, matching Your Badge from Anthers above them.",
		],
	},
	{
		version: "2026.11.10",
		date: "2026-11-08",
		lede: "A Work is edited a section at a time, the Creator side says what a Work and an account still need before release, and a signed-out buyer is asked to sign in rather than shown an error.",
		entries: [
			"A Work is edited one section at a time now. The pencil in each Info tab opens Details, Credits, Ratings or Accessibility with a single save pair, and one control beside the title opens Title and Dates; each save sends only the fields whose values moved. The three release dates lay out in one row, and the Ratings tab reads as the visitor's matrix until its pencil opens it.",
			"The media card is a Work's one management surface, so the fields still standing in the Manage tab joined it: a writing Work gets a Body tab opened from the pencil in its edit state, and a goods Work gets its fulfillment details there. View As moved into the top bar on a Work and on a Project alike, and the Manage tab is gone, leaving Reviews and Showings in the side column.",
			"A Work that is not released yet carries a setup checklist in its corner, built from the same conditions as the release gate: its media, at least one human credit, and a full set of ratings, each row opening where the fix lives. The account-wide conditions, the ATProto publishing grant and Stripe payout setup, moved to a Creator Setup Checklist on the Creator side's Works page.",
			"A creator's own Works land in their Library when they are created. They can be hidden but not removed, carry a Yours badge, and a private one says it is not released yet; a Work made before the rule is added the next time the Library is read.",
			"The purchase card on a signed-out Work asks for a sign-in rather than printing an authentication error. It names the price it can state without the quote, with the card fee inside the listed price and sales tax at checkout, offers Log in and Create a free account with the Work as the destination, and keeps Add to Cart for the scratch cart that merges at sign-in. Buy Now waits for an account.",
			"A media element that fails to load no longer tells a free user their Public Access hours are spent. The month's notice comes only from the budget the server read, a failed load asks for a fresh budget, an unidentified caller meets no countdown, and the audio players no longer start an attention claim for a play that was refused.",
			"A Work's Reviews tab gathers its summary, its verdict filter and its order into one card under the composer. The all-time and recent shares are a figure each, the recent column carries its own window label, and the version scope sits beside the controls as a quiet select.",
			"The locked, pre-release and download cards center over the Work's thumbnail, the way a locked video's page already did, instead of sitting in a two-up beside it or pinned to the top of the stage. A locked piece of writing keeps its standfirst on its own panel, and a short stage lets the card scroll.",
			"Below the phone breakpoint, the sidebar drawer is fully opaque, so the page behind it no longer reads through its labels, and its toggle is the 32-pixel button the header uses rather than a 24-pixel circle. The player's large play control and the card hovers are rounded rectangles.",
		],
	},
	{
		version: "2026.11.9",
		date: "2026-11-07",
		lede: "A Work's page can open before the Work is out, the cart is called the cart, and the Creator side and the Badge editor were rebuilt around a week of real use.",
		entries: [
			"A Work's page can open before the Work does. A creator sets a Pre-Release date beside the release date; at that date the page, its description, credits, and preview media become public while buying, downloading, streaming, and Reviews stay closed. A Coming soon card carries the price and the scheduled release date. Clearing the date returns the page to private and removes its listing.",
			"Free accounts' Time Pools are funded from a budget line Anthers sets each month, at a per-account rate capped by the smallest paid Badge's Time Pool, not a fixed share of revenue. The published ledger carries the rate, the cap, the pool, and the slice. The platform's own account no longer counts as a free beneficiary, and a free account that has never bought anything now has its share paid out.",
			"The Review composer states why a Review is not open before it opens: the Work is the user's own, it is unreleased or still in Pre-Release, its gate is not cleared, or the user has not spent time with it. An existing Review stays editable and removable, and removing one withdraws the votes it carried.",
			"What the site called the basket is the cart everywhere a person sees it: the page at `/cart`, the icon in the header, the empty and error copy, Add to Cart and View Cart, and the routes behind them. The old address redirects to the new one, the sidebar row is gone, and the header cart stays reachable at a narrow viewport.",
			"A creator can save a Badge with no perks and no Works, and a new Badge lands in the full editor rather than a reduced one. The perks table is one fixed row per tax-code kind, the Unlocks tab lists the Works whose gate names the Badge and lets a creator add or remove one, and the emblem tab gives its icons the width of the cell.",
			"The Badge cards a user sees on a creator's page are cheapest first and lead with one action, Upgrade, Downgrade, or Cancel, each charging a raise as its difference and waiting until the 1st for a decrease. A first Badge with no subscription takes a card and address in the same modal. Badges and Purchases are separate tabs in settings.",
			"The Creator side opens on Works now, with the Dashboard tab gone. The editor marks what a release still needs on its tabs and media, so a Work is not sent to release with a missing rating, credit, or file without the gap being named.",
			"A Work's release dates sit under its media. A creator can reorder credits, and the people within one credit, and every drag-to-reorder shows a preview and a landing place. A creator's own attention is no longer counted as audience time.",
			"Every media surface takes turns at the speaker, so a second player pauses the first rather than playing over it. A trailer starts when the carousel selects it, and the channel guide's arrows flip the direction autoplay moves through the guide. Video Works no longer carry an audio-only rendition or the Podcast This action.",
			"An upload's progress is shown as it runs, with the planned ladder and a page-level confirmation when the build lands. The media manager gathers its tabs and follows delivery, a downloadable Work has its media area back, and a downloaded build shows progress before it finishes.",
			"One payment method is saved with its full billing address, and replacing it moves the subscription to the new card and detaches the old ones; a card attached to a subscription carries a chip and cannot be removed. A creator's payout onboarding now counts as adult verification, with card funding as the fallback.",
			"Work tags go to ten. The image edit menu renders above the page instead of being clipped by it, the cart count clears when the server cart empties behind an open tab, a signed-out Work page uses the app's quiet meadow, every content grid on a profile leads with an owner-only create tile, and its All Content opens a New Post or New Work menu.",
		],
	},
	{
		version: "2026.11.8",
		date: "2026-11-06",
		lede: "The account's settings moved into the sidebar, the content tile leads with its title, and the site gained three more palettes.",
		entries: [
			"Settings moved into the sidebar's page area, ordered Account, Experience, Badges & Purchases, Identity & Devices, Content & Safety, Activity & Data, and Parents, replacing the row of tabs across the top. Experience gathers the theme, the starting tab, media and miniplayer preferences, keyboard shortcuts, and the Music Player's spoken-word control, which left the lens's sidebar row.",
			"Content & Safety holds Rating Controls and Content Controls as two cards now. Mature and Adult each carry their own Hide, Blur, or Show control, and Adult is one of those rather than an on-off switch with a paragraph; it stays dimmed until Adult access is on, and the information icon explains the card check that turning it on runs, including that a debit or prepaid card cannot answer it.",
			"Anthers offers four palette families now, Meadow, Reef, Ember, and Heather, each in a light and a dark variant. The public picker and the settings card share one control: a variant toggle, then the families under a swatch of each one's primary color. The public menu stays open after a palette pick and closes on an outside click, and each family carries its own palette through the botanical decor.",
			"The content tile reads title first, its three-dot menu on that row, the creator, kind, and date beneath. A locked Work carries its price or Members chip on the thumbnail, and the picture and the card behind it lose half their saturation while the text keeps its color. The Library's Hide, Show, and Remove sit in the menu, and Discovery's holds two Don't Show rows, disabled until their lists exist.",
			"A creator who set a kind of content to Hide met their own Work behind a blur instead of not at all; the veil leaves a user's own Works alone now, for the Rating and for a kind of content alike, and the Content Controls card says so. A post that linked a Work the user had hidden by kind no longer draws a veiled card for it, though the body link stays.",
		],
	},
	{
		version: "2026.11.7",
		date: "2026-11-05",
		lede: "A Work's video and audio play in the packaged apps again, and the app's sign-in handoff no longer shows its form before it has checked.",
		entries: [
			"A Work's video and audio play in the packaged apps now. A media element cannot send the session header the rest of the app uses, so delivery refused it before play began. The URLs a Work's payload hands back now carry a signed, Work-scoped media token, and the delivery route still runs the access, Public Access meter, and household gates a session runs.",
			"The app's sign-in screen starts in a checking state when it opens, rather than on the handle form. A return from the browser with a sign-in still open used to show the form for the half second before the shell answered, which read as a sign-in that had failed. It moves to the waiting state when the shell reports a pending enrollment, and falls back to the form when there is none.",
			"The page between the app and its identity server names the Anthers app on a phone now, where its copy used to say Anthers Desktop.",
		],
	},
	{
		version: "2026.11.6",
		date: "2026-11-04",
		lede: "Signing in from the app finishes where it started, with nothing left to approve.",
		entries: [
			"The round trip through an identity server now produces the app's sign-in code itself, at the point the server sends the browser back. Until now that return landed on a page asking the person to approve the device a second time, in wording that still called the desktop app the Studio. The identity server's own consent screen is the grant, so the extra step is gone.",
		],
	},
	{
		version: "2026.11.5",
		date: "2026-11-04",
		lede: "Signing in from the app holds together from the first screen to the last.",
		entries: [
			"The app asks its shell for the stored session as it starts, instead of being handed it after it has already asked. A session that was on the device could render as a signed-out app, because the handover arrived after the page had looked.",
			"The address the browser lands on after an identity server, `/auth/callback`, is a page rather than a missing route. It offers to open the app and tries the app's own link by itself, so the sign-in finishes whether or not the browser hands it over on its own.",
		],
	},
	{
		version: "2026.11.4",
		date: "2026-11-04",
		lede: "A sign-in that finished in the browser now shows up in the app.",
		entries: [
			"The app waits until it is on screen before asking the server who is signed in. Finishing the sign-in in a browser leaves the app in the background, where Android freezes its page; the refresh that used to run there could complete on the server and never reach the screen, so the app looked signed out of a session it already held.",
		],
	},
	{
		version: "2026.11.3",
		date: "2026-11-04",
		lede: "Signing in from the app no longer waits for a link to come back.",
		entries: [
			"The app asks the server whether its sign-in has been approved, instead of waiting for a one-time code to arrive over a link. The browser is still where the identity server asks for the password, but a browser that does not hand off, or a phone that closed the app while it was there, no longer leaves the sign-in half finished: opening the app picks it up and completes it.",
		],
	},
	{
		version: "2026.11.2",
		date: "2026-11-04",
		lede: "Signing in from the app starts at the person's own identity server again.",
		entries: [
			"The app's sign-in asks for a handle and hands the browser to the server that holds it, then comes back to the app once that server has confirmed who the person is. Until now the browser leg expected an Anthers session the phone's browser did not have, so it landed on the web login page and the sign-in never returned.",
		],
	},
	{
		version: "2026.11.1",
		date: "2026-11-03",
		lede: "The apps' sign-in screen stopped being a card inside the site's chrome.",
		entries: [
			"The packaged apps open on a full sign-in surface now, framed like the login page it is: the botanical sprays bracketing a cream card, the Anthers lockup, the heading, and the handoff to the browser, with the meadow closing the bottom of the screen. The marketing topbar and footer are gone from it, because a window with no address bar has nowhere for them to lead.",
		],
	},
	{
		version: "2026.11.0",
		date: "2026-11-02",
		lede: "The Android app opens at its own door and fits a phone, and a creator's page reads by month.",
		entries: [
			"The Android app opens at the sign-in handoff now, rather than at the marketing homepage: somebody who has installed the app is past the pitch, and wants their account or the door to it. Signed in, it lands on the account's starting tab, and the marketing pages stay reachable by link.",
			"The app's topbar and page edges clear the phone's status bar, camera cutout, and gesture bar now, in both portrait and landscape: the topbar carries a strip the height of the system inset, and the page's bottom edge follows the real window inset the shell measures rather than a value the webview cannot see.",
			"The signed-in phone shell carries Library, Discovery, and Settings in a bottom tab bar, one tap away rather than behind the navigation drawer, which keeps the filters and page sections it is actually for. The player bar stacks above the tabs rather than covering them.",
			"A creator's page splits its grid into months now, newest first, with the month's name and a rule above its section and a vertical ellipsis where a run of months had nothing. A screen reader hears the span the ellipsis stands for, so a quiet stretch reads as a quiet stretch rather than a jump in time.",
			"A physical good's Shipping & Policies facts sit in one joined block now, three labeled values where the column is wide enough and label-and-value rows where it is not, with Buy Now and Add to Basket centered beneath the facts rather than at the panel's foot. The general tax category reads General Physical Goods, which is what the row means.",
			"The About page says the exemption application is filed and pending, now that the Form 1023-EZ was submitted on 2026-11-02; the determination is the IRS's to make.",
			"A private Work's media no longer reaches an account that cannot open the Work, a refund of a basket holding a Badge closes the Badge and the benefits it carried, and an erased account no longer leaves a subscription charging a card with no account behind it.",
		],
	},
	{
		version: "2026.10.40",
		date: "2026-10-30",
		lede: "A physical good's gallery shows its pictures on the deployed site, and the platform's side of the Android app is in place.",
		entries: [
			"A physical good's gallery shows its pictures on the deployed site now. Each address is resolved by storage when the listing is read, where the page rebuilt it from the picture's key as a site address that only the local storage backend answers; on anthers.org it returned the site's own page, and the gallery drew placeholder icons. The creator's editor draws each picture from that same address.",
			"The site answers `/.well-known/assetlinks.json` now, the file Android reads to see that an `anthers.org` link belongs to the Anthers app, naming the app's package and the release certificate's fingerprint. The path used to return the site's page, which Android reads as nothing; a device needs an app that registers the link before it opens the app, and the mobile app's next build carries it.",
			"The authorize page can hand its one-time code to a phone now: `?redirect=mobile` returns it over an `anthers.org` link rather than the desktop's `anthers://` scheme, because any Android app may claim a custom scheme. The web build knows its shell now, so a phone can have its own start page and settings section rather than the desktop's. Signing in from the Android app is still to come.",
		],
	},
	{
		version: "2026.10.39",
		date: "2026-10-29",
		lede: "A physical good's page is the storefront now, and its creator edits the good where a buyer meets it.",
		entries: [
			"A physical good's page shows its pictures as a gallery now: up to eight of them, each shown whole inside a square frame, moved through with arrows or the thumbnails beneath, and each carrying the description its creator wrote for users who cannot see it.",
			"The page is composed around those pictures, with the variants and the price box beside them and the buy buttons at the foot beneath both. A catalog card takes the gallery's first picture as the good's art, so a good's pictures are chosen in one place rather than two.",
			"A creator's own view of the page is the editor now: each variant row and the picture gallery carry a pencil, and shipping, handling time, and tax category sit under the price box as the facts a buyer reads. The Goods Management area is gone from the Manage tab, because a good no longer opens a media manager.",
			"A visitor who is not signed in reads the price as a breakdown now: the good's price, its shipping, and sales tax marked as calculated at checkout, with a note that an account is what shows the total with tax, because the estimate resolves from a saved billing address.",
			"A good's page adds the smallest number its listing will take to the basket, and the count is changed there now, where the line's quantity already lived, rather than in a stepper beside the buy buttons.",
			"A creator's own draft reads in its storefront before it has a price, saying the good is not priced yet and naming the Access row as where to set one, where the page answered that the good was not priced for sale.",
			"A draft's kind is changed from the chip under the Work's title, the one that already names the kind to a user: it carries a pencil and saves on the choice, the way the access chip beside it works. Only a draft whose kind could still change carries the pencil, and a released Work's chip is read-only.",
		],
	},
	{
		version: "2026.10.38",
		date: "2026-10-28",
		lede: "A physical good's variants and image are edited beside the store panel they configure, and each answer on the listing saves on its own.",
		entries: [
			"A physical good's variants and its thumbnail are edited in a Goods Management view opened from the store panel itself, rather than at the bottom of the Manage tab. Shipping, handling, and tax stay in Manage, because they describe the parcel rather than what a buyer picks.",
			"Each answer on a good's listing saves on its own: a save reads the row as it stands and writes only the part it changed, so an edit to variants no longer undoes a shipping price set in the same sitting.",
		],
	},
	{
		version: "2026.10.37",
		date: "2026-10-28",
		lede: "A video's quality rungs carry less data at the same quality or better, and a dialog closes the way it opened.",
		entries: [
			"A video's quality rungs are encoded for each picture's own complexity now, at a constant quality under the rate the rung already carried. The smallest holds its quality in fewer bytes, the two above it measure slightly better, and the whole set is lighter. The master playlist advertises the rate each rung measured rather than the one the ladder aimed at, so a player chooses from what a rung needs.",
			"The subscription confirmation, the report dialog, the Work and post pickers, and the Creator side's frame and thumbnail pickers close with the motion they opened with now, rather than vanishing the moment they are dismissed, and each opens on a fresh state rather than the answers from the last visit.",
		],
	},
	{
		version: "2026.10.36",
		date: "2026-10-28",
		lede: "The About page's team section runs on Parker's portrait, and the tables underneath every page were reorganized, with nothing else on the surface changing.",
		entries: [
			"The About page's team section is laid out around Parker's portrait now: his name and role above the opening of the bio, a landscape photograph beside those first paragraphs, and the rest of the passage running the full measure below them. The Rilke quotation closes the section behind a hairline.",
			"The tables underneath the site were reorganized: ones that had grown into each other were merged into the rows they belong to, tables nothing wrote to any more were removed, and the rest were renamed so that a name says what its table holds. Every row was carried across rather than recreated, and nothing a visitor or creator does changed, down to the shape of the file an account can export.",
		],
	},
	{
		version: "2026.10.35",
		date: "2026-10-27",
		lede: "Anthers holds a session for an identity it hosts and no password behind it, and the identity card links an identity on another server to where that server manages it.",
		entries: [
			"Anthers holds a session for an identity it hosts and no password behind it now. A session the identity's server refuses to renew ends rather than being reopened with a stored credential; the person signs in again, and the identity card's reset installs a fresh one.",
			"The identity card links an identity on a server Anthers does not run to where it is managed: a Bluesky identity goes to Bluesky's settings, where its password, handle, and signed-in apps live, and any other server keeps its host name and a sentence saying that server holds the credential rather than Anthers.",
		],
	},
	{
		version: "2026.10.34",
		date: "2026-10-27",
		lede: "Signing in leaves Anthers for the server that holds the identity, a shared creator profile unfurls with a card of its own, and the creator page's tabs are grouped by what they show.",
		entries: [
			"Signing in asks for a handle and nothing else now, and the browser leaves for whichever server holds that identity: an Anthers handle goes to anthers.social, a Bluesky one goes to its own server, and the grant that comes back becomes the session Anthers keeps. The password is typed where its hash already lives, beside the reset, the second factor, and the consent screen.",
			"An email address no longer signs in, because it cannot start that handoff, and the password form, its reset link, and the desktop app's in-app sign-in went with it; the desktop hands off to the system browser, which is the one shape that keeps a webview from asking for a password.",
			"The Privacy Policy says where signing in happens: the person types a handle, the server that holds it asks for the password, and it confirms who the person is before Anthers is allowed in.",
			"A shared creator profile unfurls with a card of its own now, composed from the banner and the portrait its creator set and laid out the way the profile page is, rather than the square picture cropped into a wide box.",
			"A creator page's tabs are grouped by what they show: the creator's Dashboard alone, the profile's own Badges and Credits, and then everything the creator has put out, with a view per released Work type. The creator lands on their Dashboard and a visitor lands on All Content, and the address bar names a tab only where one was chosen.",
			"A Badge's perks name seven kinds now, Digital and Discount among them, and a rung has to name a kind or open a Work before it can be saved; an empty row means unfinished rather than a support payment.",
			"A perk row is a type and a description, the Works list sits on its own Unlocks tab in the Badge Maker, and the rows reorder by their grip or with the arrow keys.",
		],
	},
	{
		version: "2026.10.33",
		date: "2026-10-26",
		lede: "Signing in takes the password an identity's holder chose, a physical good is listed, bought, and shipped by its creator, and the Badge Maker is three tabs.",
		entries: [
			"An account signs in with the password its holder chose now. The person picks it when the identity is created, the identity's own server answers with a session, and Anthers keeps that session rather than a copy of the password; a handle on another server still takes that server's door.",
			"An Anthers handle goes to anthers.social to sign in, and the emailed code sits underneath as the way in for an account made before passwords, or for one that has not set its own yet. The identity's own Settings card drives that server's reset, so proving the address and choosing a password is the whole of it.",
			"The desktop app signs in with the identity's password too, through the same door, the same two guess limits, and the same refusals as the site, keeping a code field for the case a server asks for one.",
			"A physical good has a listing now, set in the Creator side's Selling section on the Work: what shipping costs, how long it takes to leave, what it is for tax, and the choices a buyer makes, each with a stock count.",
			"A buyer picks a good's options and a count, sees the goods, shipping, and estimated tax as one total, and pays once. Stock is reserved at checkout, so two buyers asking for the last one are answered in turn rather than oversold, and a line that cannot be bought as it stands stays in the basket with the reason it cannot.",
			"Every paid physical purchase opens a shipment: the creator gets a packing list naming what to send, where it goes, and the date it should post by, and marking it shipped takes a carrier and a tracking number. The buyer gets a page for the parcel that says where it is, links the carrier, and offers confirming receipt or reporting a problem.",
			"Confirming receipt opens the complaint window, reporting a problem is offered only while that window is open, and a buyer who never confirms has the wait closed fourteen days after the parcel shipped.",
			"A physical good's money is held until the parcel lands and the complaint window closes, rather than paid when the order is placed, and the Payouts page states that hold beside the fourteen days support keeps.",
			"A physical Work is priced from the Access row its buyer qualifies for, so a supporter is charged the rung's own price; the platform-wide merch discount is gone, and Anthers' own goods carry per-rung prices like any creator's.",
			"Every physical good is packed and posted by a person now, Anthers' own apparel included, and the Printful integration behind the old catalog is gone with it.",
			"Anthers writes a hosted identity's records through the person's own grant once the identity has authorized it, and a grant that was narrowed or withdrawn is reported rather than worked around. An account with no credential to write with at all is named on the Creator side's ATProto card and on its identity card, each pointing at the fix.",
			"An identity's server address is read from the directory rather than from Anthers' copy of it, so a Settings card names the server the identity actually lives on and an export asks the server that holds the repository.",
			"The Privacy Policy and the Security section say what happens: the person chooses the password, Anthers holds a session rather than a copy, and the emailed codes are address verification, signup resumption, and recovery.",
			"A sign-in that arrives from another site's origin is refused before the password is checked.",
			"A released Work that somebody saved is withdrawn when its creator deletes it, not destroyed, and the kept copy stays. A Work that only its creator saved is still deletable, and an account deletion's preview and its wipe answer the same question about what Anthers keeps.",
			"An identity that moves to Anthers chooses its password on the server as it arrives, so it can sign in elsewhere with the identity it brought instead of one whose password nobody ever saw.",
			"The Badge Maker is Basics, Emblem, and Perks tabs now, and every art change waits for Save, so Cancel writes nothing. Perks are added from one button with the types explained beside it, a Badge lists the Works it opens, and the price panel shows only what comes off the creator's side.",
			"A composed Badge rebuilds its emblem when its shape or background changes, so a creator no longer picks a new icon to move a field.",
			"Thumbnails, banners, and avatars keep the whole upload behind the image they show, and a framing dialog reopens where the creator left it. A Project's cover is its thumbnail at the Work poster's 16:9 shape, a profile's wide image is a banner, and its picture is an avatar.",
			"The signed-in header's account menu is gone; its destinations sit in the sidebar and the account pages' footer, and the theme choice is a card under the account card on the Account tab.",
			"Edit Work Access is one panel rather than two halves, its take-home is a line per row with the deductions behind an (i), and a row that admits nobody greys its price instead of showing what it would have paid.",
			"The copy says a Work is released and a Post or a Project is published, in the Creator Terms, the Privacy Policy, the credits tab, a block notice, a creator's profile empty states, and the Creator side's own controls.",
			"Stepping through Discovery's recipes with the keyboard chords moves one chip per press now, rather than dropping a step when two presses come quickly.",
		],
	},
	{
		version: "2026.10.32",
		date: "2026-10-25",
		lede: "A Work anybody saves is kept indefinitely now, Discovery absorbed Network into one stream, and a Sticker can ride any comment or review.",
		entries: [
			"A Work anybody has saved to a Library is kept indefinitely now, and the cost is Anthers'. Nothing expires, no user elects anything, and no storage allowance is charged for it; a creator can withdraw a Work or close an account without starting a countdown. A copyright takedown, a child-safety quarantine, and a legal hold still take the bytes anyway.",
			"The Preserved mark sits on a media version now, which is what Anthers actually keeps: it follows a version into the archive, a replacement's new bytes inherit it, and the Versions tab dates it by the version's own upload. The storage meter reads that mark, so an archived version of an unpreserved Work still bills its creator and a preserved one does not.",
			"Discovery is one tab now, and Network became its My Network preset: the recipe's candidate stage picks from everybody, the people a user follows, the creators it supports, or what it has saved. The signed-in nav is Library and Discovery, a stored starting tab of Network lands on the merged tab, and /network redirects there.",
			"A user can save Discovery's recipe under a name, give it one of eight colors, and order the saved ones, and the chips row carries them after the two built-ins. Ctrl+[ and Ctrl+] step through the whole row, and both chords are rebindable in Settings.",
			"A Sticker rides any visible comment, reply, or Review now, and it pays the nearest creator up the thread: a creator's own comment pays them, an ordinary reply beneath it pays them too, and a chain of ordinary users pays the post's creator. A Review always pays the Work's creator, and every picker names who the money reaches.",
			"A Sticker's mark counts the levels a thing has received rather than how many it got: an outline gains a stripe for each distinct amount, cheapest outermost, so one Sticker at each level and fifty spread across them look identical. A giver's own Stickers are listed in the picker, which is where one is taken back now.",
			"A creator's earnings count Sticker income beside the Time Pool and Badges now. The report had left it out while settlement always booked it, so a month supported by Stickers read short by exactly what was directed. Any account's dashboard also shows what it directed this cycle.",
			"A Work's media versions carry names now, set where a version is added and kept in its archived row, and a signed-out page lists every version added since the first release as a name and a date. The byline says how many times the Work has been updated and names the newest, and files, sizes, and earlier originals stay creator-only.",
			"A Work's reviews narrow to its current media version now, from that version's date forward, and the aggregate narrows with the list; the section reads Since this version while it is narrowed and keeps a way back. A Work whose first upload came before its release never had a second version, so it offers no control.",
			"A paid Badge's price reads as five lines that add up to it now: the Time Pool paid by time, the Sticker budget, the storage allowance reserved at the vendor's rate, the card fee, and Anthers Support. The signup ladder, the money diagram, and the subscription calculator publish the same five lines, so the split a user is shown and the split the payout job pays cannot disagree.",
			"The signup page's Cloud Storage row names both purposes one allowance covers, a creator catalog or the account's own files, says that at-cost top-up starts at Root rather than everywhere, and mentions bring-your-own storage.",
			"Being listed as a creator means setup is finished now rather than creator mode being on: discovery, creator search, the Discord roles, and the Sticker recipient rule all ask the new question, and releasing a Work has nothing to do with it. An account that has only opened the Creator side reads as an ordinary user.",
			"Every kind of Work draws its own placeholder poster when it carries no thumbnail, from a waveform for music to a barcode for a physical good, and the feed tile, the Library, the Creator side's list, and the Channel Guide share it. A video no longer needs a chosen thumbnail to be released, so a creator can release one without Anthers choosing a frame from it.",
			"The pages a user consults rather than acts on keep the public shell while signed in now: the resources and their calculators, the FAQ, the policies, the parent and copyright pages, release notes, status, and the issue form. A signed-in user following one from the footer reads what a stranger reads, with no sidebar over it.",
			"The Library finished its rename in the places the old word survived: a Project's Works and Posts are its lists rather than its shelves, and the copy on the Creator side, the pickers, the feed tile, and the published legal pages follows. The Bookshelf lens keeps its name, and shelf still finds the Library in search.",
			"The Library and a creator page draw a Work with the feed's own tile now, so a saved Work no longer looks like a different product depending on which page lists it, and Projects join Works and Posts in one grid. A saved post carries the kind chip its neighbors had, and a missing creator reads Unknown creator rather than a question mark.",
			"The Channel Guide reads in either orientation now: Columns keeps creators left to right, and Rows puts them top to bottom with each creator's programs running older to newer, the ruler, the tuned rail, and the play controls following the axis. The choice is remembered on the device and carries across all three lenses.",
			"The Work page's upload banner is gone, and the progress it repeated renders in the placeholder where the file lands, for the kinds that hold one file.",
			"The hosting-subsidy card is gone from a creator's payments page. It said Anthers covered part of a creator's hosting costs, and nothing charges a creator for hosting, so it described a cost nobody pays.",
			"Signing in by handle asks Anthers whether it hosts the identity instead of reading the handle's suffix, so an identity that arrived by migration keeps the handle it brought and reaches Anthers' own sign-in rather than the Bluesky door.",
		],
	},
	{
		version: "2026.10.31",
		date: "2026-10-24",
		lede: "An account can export its identity and carry it to another server, a Work's media became something with versions, and Discovery's recipe became three choices a user makes.",
		entries: [
			"An account can download its identity as one bundle now: the public repository, every space with its records and blobs, and the JSON Anthers keeps. A deletion asks for a bundle taken in the last seven days, names the last one taken, and proceeds once somebody downloads one or deliberately chooses to delete without it.",
			"The Identity tab names the server holding an account's identity, links its account page where one exists, and says when Anthers is the host. It lists what Anthers writes and offers disconnecting the app, which takes the listings down and ends every write until permission returns. An identity can move to another server, an operator's step that verifies the copy before the old one is retired.",
			"A purchase writes a signed receipt into the buyer's own space: the Work's public id, title, and kind, both DIDs, the date, and the processor's transaction id, and no amount, fee, tax, or payment method. A refund is a second record naming the receipt it follows, and the receipt itself is never edited. A download carries a ten-minute grant for its one file, and a refund stops the next grant.",
			"An account can connect to Discord from either settings page, and Anthers keeps two roles there in step: User for every account, Creator once it has released a Work. A daily sweep reconciles both directions, deleting an account takes its roles with it, and the Privacy Policy names the Discord user ID Anthers stores.",
			"A gated Work's manifest lives in a space the creator's own server holds, and Anthers answers that server's gate as a managing app. A user reads the manifest with a short-lived credential bound to the request, and the answer's MAC is verified before its file list is believed.",
			"New Work is four cards now: name, category, type, and delivery. Choosing a type creates the private draft, nothing uploads during the flow, and the Work's page carries every way to add media. A replaced Work keeps its earlier media as a version its creator can download or remove, dated when it was added, and a released Work gains a new version the same way.",
			"A Work carries one Release Date now, where a checkbox and a scheduled time used to answer the same question. Empty keeps it private, a time already passed releases it now, and the Now button fills that time; a future time schedules it. Both date fields explain themselves behind an (i) beside the label.",
			"A Work's gate names one of its creator's Badge rungs now, and the amount follows that rung. Repricing a rung moves every gate on it in the same transaction, and deleting a rung a Work still gates on is refused rather than leaving a door with nothing behind it.",
			"A contribution with several people is one card in the credits editor now, carrying its role and type over a list of contributors and reading as one row per person on the Work page. A creator naming themselves accepts that credit when the Work is written, and a contributor with no network identity keeps a neutral circle rather than a gap.",
			"A creator's profile has a Credits tab that reads out every released Work naming the account, grouped by role and linked with its year. The account also sees the credits it has not confirmed there, with the Accept and Decline controls the Work page carries, so reviewing an attribution no longer means finding each Work.",
			"Accepting credit for a Work asks publishing permission before anything is recorded, so a refusal leaves no row behind and a later attempt can still succeed. A creator whose scheduled post loses that permission is told it did not go out, once per schedule.",
			"Badges and Purchases are one page in Settings now, and the Badges tab is a card grid: each card carries the mark, name, monthly amount, and description, with the rung a user holds and the one they picked marked. A creator's cards open the Badge Maker in a dialog, and a new Add a Badge card sits in the grid.",
			"The User and Creator switch moved into the header beside the logo, and the user sidebar gained Settings and lost its own switch. A creator's Dashboard is the first tab on their own profile, and /studio leads there too. Log Out is a card at the top of the Account tab on both settings pages, and the Library now shares Network's page shell.",
			"Discovery is one stream now, with a recipe bar that sets it: From picks the candidates, Order picks the mix, and Window narrows what came back, and all three ride the URL. The old Modes and presets are gone, so a stale link to one lands on the stream, and each card says why it is there.",
			"The Music Player, Bookshelf, and Channel Guide lenses read every user tab now, not just the Library. Discovery runs all three over its one stream, and the rows a lens does not draw gray out rather than narrowing the feed it reads.",
			"A shared Work, post, and profile each preview as itself now, with its own title, description, and image, and each names its own page as the canonical address. A share link is treated as a locator rather than a page, so it points at the Work it opens, and an unresolvable link still shows the site card.",
			"The note that says who shared a Work is a paper-airplane control on the media now: on an embed it opens only under the pointer, and on a share link it opens on arrival and closes after thirty seconds or on the first interaction. The share sheet names its shapes Share Link and Embed Code, and two links minted at once both succeed.",
			"The 1200×630 share card is a crop of the light 16:9 banner now, so its wordmark, spray, and bee stay whole and the frame carries no black padding where a transparent corner used to be.",
			"Every standing page has its own title, description, and canonical address in the head now, so a pasted policy or marketing link no longer claims to be the homepage. robots.txt states what crawlers may read, and sitemap.xml lists the standing pages. The catalog stays out of the sitemap, because a listing there could publish an existence a Work's rating withholds.",
			"A Work's media gained a theater mode beside full screen that takes the content column's width and leaves the page in flow, carried by the video player, comic reader, and ebook reader. Full screen and theater join the search bar's chords as the account's own rebindable keys, and the sidebar's toggle is Ctrl+/ by default.",
			"A post's grid tile picks its thumbnail through the same allow-list a title's mention uses now, so an Adult Work's thumbnail stays out of a post shown to somebody whose rating hides the Work. A user who has opted in and verified still sees it.",
			"Follow, Block, and Report sit on the line with a creator's handle and follower count now. Follower notifications open the profile they name, a suspension notice no longer links to a page that never existed, and the comment and review links land on the tab they name. Activity lines say who did what, the feed groups by day and holds its order, and the bell is drawn only when it has a count.",
			"The app's own roadmap page is gone, and the wiki roadmap is the only one. The release notes head each release with its version and its date spelled out, and the shipped-goal chips went with the page they pointed at.",
		],
	},
	{
		version: "2026.10.30",
		date: "2026-10-21",
		lede: "Guided view became a per-page choice for a comic's creator, the Creator Terms state the credits policy, and the feed's music and book lenses went live.",
		entries: [
			"Guided view is a per-page setting on a comic now, off by default: a page with it off shows no detected regions, asks for nothing, and reads whole to every user. Turning it on shows that page's proposals and the controls that define them, and only an enabled page can require its panels. Releasing never waited on a confirmation and still does not, and a creator's preview now matches a user's.",
			"The Creator Terms state the credits policy now: every Work a creator releases carries credits, at least one has to name a human, Created and Generated are defined, and a false credit is the violation. The terms also say Anthers does not run AI detection.",
			"The Music Player and Bookshelf lenses read the Network feed now. A track arriving there groups under the Project it was released on, and the lens opens that record whole with its own track count, while the rows a lens does not draw gray out rather than narrowing the feed it reads. The Channel Guide stays grayed on the feed, because its programs play inline and a feed entry has nothing to play.",
			"The Channel Guide draws itself like a schedule now: fixed-height channel bugs at the top, program blocks aligned row for row, and a rank ruler down the left naming positions from the newest. The playing view carries that ruler into its rail, marking the row above the current one Up next, and the up-next control became a directional pill that names the next program or says that nothing sits above.",
			"A Work's owner sees the page and section counts its users see now: a comic a creator opened no longer says the book has no pages yet, and an ebook owner is sent to the reflow reader rather than the page one.",
			"The sidebar's Library, Network, and Discovery rows keep one order now, and the drag-to-reorder control is gone. A session opens on a starting tab instead, an account setting that defaults to Network and is chosen from a Where You Start card in Settings; an account that had rearranged its tabs lands on the tab it had put first, and the desktop app opens its user side on that tab.",
			"The player bar enters and leaves rather than appearing in one frame, and the page's bottom padding moves on the same duration, so pressing play no longer shifts the content under the pointer. A track change cross-fades the cover and lifts the title and creator a few pixels, the queue and lyrics panels enter and leave the same way, and a bar on its way out still shows what it was playing.",
			"The share sheets, the post page's confirmations, the profile block confirmation, and the three delete dialogs on the Creator side rise a few pixels, settle, and stay through their overlay's fade, keeping the name of what is going away on the box until it is gone.",
			"Every transition and animation follows the system's reduced-motion setting now, landing on its final state including any added later, and a loading spinner keeps turning at a slower rate because a frozen one reads as broken.",
			"A Bookshelf spine's tooltip stops inventing a page where a listing carries no page count.",
			"A keycap carries its own ink now, so a chord inside a button stays legible; Ctrl+K on the active search toggle had been there and unreadable against the button's label color.",
		],
	},
	{
		version: "2026.10.29",
		date: "2026-10-20",
		lede: "The signed-in site reorganized around three tabs and one search box, and the Work page took one media shape whatever the Work holds.",
		entries: [
			"The signed-in site's first three tabs are Library, Network, and Discovery now, each with one header and its own arrangement. Library keeps its lenses over what was saved or bought, Network gathers the feed, and Discovery leads with people and the whole site rather than the projects Browse listed.",
			"Network gained a Membership section that widens the feed to creators supported or to the creators behind anything saved or purchased, and Discovery carries the same Modes and Lenses arrangement, with Graph ranking creators by how many of the people a user follows also follow them and Ticker running the whole site's newest entries. Each mode names its formula and parameters above the content.",
			"The addresses moved with the names, /feed to /network and /discover to /discovery, and the signed-in sidebar collapses to a rail of icons on a desktop, keeping Network, Library, and the Creator side's places one click away while the page takes the width back. Each icon keeps its label as its accessible name and hover title.",
			"Search lives in the topbar as one control with two modes now. Search opens on Ctrl+K and looks across Creators, Works, Projects, and Posts, taking names and titles first and reaching bios, descriptions, and Post bodies only when that comes up short, with the account's own work, anything in its Library, and the people it follows ranking ahead of the rest.",
			"Filter opens on Ctrl+F and narrows the view on screen without leaving it, reading the query the Library and the feed already understand. Both shortcuts are an account setting with those defaults, and a rebound Filter gives the browser's own find back.",
			"The Music lens reads the Library as releases and tracks now: a saved Project holding music is a release, a saved music Work with no Project is a one-track release, and saved tracks group under the Project they came from. Opening a release turns the grid into the album view with its tracks and transport, where a Project saved directly opens whole and one reached through saved tracks opens those.",
			"A shared Work link unfurls as the Work now: the web origin answers /works addresses with the Work's own title, description, and thumbnail in place of the site's static card, so a link to a game, a track, or a book says which one it is before it is opened. The site card answers wherever the Work's card cannot, including a Work this user may not see.",
			"The Upload page reads as the kind that was picked now: the card under the picker states that kind's facts, whether the video set and cap, audio conversion, the image gallery, a comic's page images, a book's EPUB and PDF rules, or each platform's build format. A comic takes JPG or PNG page images, and a new PDF is refused there.",
			"Choosing Web swaps the one-file picker for an engine export's folder or a zip of it, with the entry file and threaded posture answered before the build row exists, and the upload carries on to the Work's page where Hosted Build reports it.",
			"A comic releases without panel work now: panel detection proposes only to the Work's owner, every other caller gets the pages a creator confirmed, and a Work with nothing confirmed reads as whole pages with no panel mode, turning a page at a time as guidance is added. The Creator side says plainly that confirming panels is optional.",
			"The Work page's media area is one 16:9 stage for every kind now, so the card never grows with what it holds: an image pillarboxes or letterboxes inside it, a comic and a book take its full height, writing scrolls in its own measure, and the video player fills it as a column without clipping its chapters or its meter.",
			"The Details tab leads with the description and puts the release below it, the rating tab moved its boundary note behind an information icon, and a shared creator card carries a thumbnail, name, bio, and follow control across Showings, the Creators listing, and Discovery. Audio's Manage tab gained video's Media Status card, and a centered Work title keeps its pencil in the right gutter.",
			"A Project can wear one of its Works as its thumbnail: the Project points at a Work in its list and reads that Work's current thumbnail, so changing the Work's thumbnail changes the Project's, and a chosen Work that is hidden, out of the list, or deleted leaves the Project on its uploaded image. The Project's two description fields are one, the tagline gone.",
			"A Project's list order is the creator's choice and the page serves it now, with Manual, Release Date, Original Release Date, and Alphabetical saved on the Project along with direction, so the public page, the owner's lists, and an album's queue agree. Manual remains the only order the grips change.",
			"A Post's title can name a Work with @ now, and every surface renders the Work's current name from the id the mention stores, so a retitle reaches titles written before it. A mention of a Work this user may not see falls back to plain text and never links, and a Work's Showings tab lists the published Posts whose titles name it.",
			"The Post page's controls gathered into a Work page's shapes: Share and Save at the right end of the reaction row, with Save putting the Post in the Library beside Works and Projects, the edit history in a modal that no longer shifts the page, and one owner pack at the title for Publish, Unpublish, Pin, and Unpin. Bookmarks moved into the Library, and Show on the timeline left end to end.",
			"A gated video or game Work carries a storefront now: screenshots and a trailer sit under the price or unlock card, with side chevrons and a thumbnail strip, so a user can see what stands behind a gate before deciding. A Work with no preview set renders the page it rendered before.",
			"A creator tags a Work from its Details tab now, up to five tags, chosen from the tags released Works already carry with a count beside each or typed as a new one. The feed, Library, and Discover filters read the same tags, and a visitor's read view shows them beside the description.",
			"A Review's text is optional now: a verdict alone counts in the Work's recommended share and its Recent share, the reviews list shows only the ones with writing, and an empty state distinguishes no reviews from no written reviews.",
			"A basket survives opening it now: the stored basket was cleared the moment a checkout session existed, so opening the basket and walking away erased it and emptied the header badge. It now clears only the items a completed charge carried, resumes an unchanged basket's open session rather than starting a second, and refuses a session already paid but not yet completed.",
			"The music Work's player lost three shape problems: lyrics open as a drawer over the waveform at a fixed height rather than growing the stage, the transport centers elapsed time, the skip-and-play cluster, and remaining time in one group, and a waveform is drawn from each passage's loudness rather than its loudest instant, so a mastered track stops reading as a wall.",
			"Newly processed tracks carry the new measure, and a recompute pass reads the stored drawings back from each Work's source.",
			"The Badge Maker lives on a creator's own profile now, in the Badges tab above the supporter-facing ladder, and a rung added, renamed, or given art there updates the ladder on the same screen. A profile's fields edit in place, with a pencil on each; the batch form and preview toggle are gone, and Member since sits beneath the bio.",
			"Creator Settings is rebuilt around a Communications table, where Sales, Refunds, and Payouts each answer None or Email, and a Your ATProto Connection card lists every collection Anthers publishes, how many records the identity holds, and a link to each.",
			"The Upload page's page sets report themselves now: each added file gets a row with its name, size, percent, and cancel, files not yet started wait in a queue that survives Creator navigation, a failure holds the pick at that file with Try again and Skip, and Stop adding the rest keeps what landed.",
			"A pick attaches as one mutation and asks one render rather than one per page, and a video's tall rungs encode from a single decode, keeping the first quality's early release while the ladder finishes sooner.",
			"The Creator side's Works table holds one rule at every width now: Description is the only flexible column and clips as it narrows, the table scrolls once it reaches its floor, every cell centers, Access moved under the Work title, and a Reviews column reads the net and its two counts.",
			"The signup page carries one optional ask now: the Creator Badges step, its fee breakdown, and its creator finder came off, and the Anthers Badge is the page's only optional step, unnumbered. A pending signup made before the change still applies its creator picks.",
			"The signed-in footer sits only on the account pages that use it, Badges, Purchases, and Settings, and the homepage's first section after the hero is revealed on load rather than waiting for a scroll. An audio hover preview follows the sound setting and carries the speaker button video previews have, and a dashed rating cell reads N/A where its rung is unreachable.",
		],
	},
	{
		version: "2026.10.28",
		date: "2026-10-18",
		lede: "An Image Work carries a set of pictures now, a creator's financials are explained and calculated on one page, and the signup Badge matrix shows each rung's split and discounts as they actually run.",
		entries: [
			"An Image Work holds a set of images now: one Work, one upload rail, several pictures the creator orders, and the Creator side's image section edits the set with add, remove, and reorder. The first picture leads as the thumbnail a listing and a shared link show, and the Work page displays it with a lightbox that steps through; a one-picture Work reads as it always did.",
			"A creator's financials are explained and calculated on one page now, at /resources/creator-financials: how support, sales, and storage pay, worked through with a calculator over what somebody would host, how many supporters, and what they would sell, with figures read from the same fee constants the site's other published figures use.",
			"The free account's pool on that page renders the Time Pool Fund's published monthly figures, stating the figure varies where the month's numbers are not in hand, and the two staging calculators the page replaced answer their old addresses with redirects.",
			"The signup Badge matrix shows the merch discount each rung actually carries now, read from the same constant the store applies, where every cell used to answer Yes under a Not Built Yet mark; and the free column's monthly figure says its amount varies, explained behind the information icon, where a flat note used to sit under the value.",
			"The Badge matrix gained an Anthers Support row, naming for each rung the portion of the monthly amount kept for Anthers' own costs and the charitable programs, derived beside the other money lines rather than typed, so the whole split reads in the matrix before a rung is picked. The free rung has nothing to split, and the walk-down table that sat below it left the page.",
		],
	},
	{
		version: "2026.10.27",
		date: "2026-10-17",
		lede: "A free account's Time Pool comes from the Time Pool Fund now, a video releases the moment its first quality is ready, and the states a Work page used to render as nothing hold their places.",
		entries: [
			"A free account's Time Pool is funded by the Time Pool Fund now: Free Access's stated share of the remainder, published monthly, divided across the cycle's active free accounts. The free figures the site quotes read the Fund's published ledger rather than a fixed per-account figure, and a place still waiting on the fetch says the figure varies with the month rather than showing a stand-in.",
			"A video releases as soon as its first quality is ready now, where releasing waited on the whole ladder, and the processing behind it got faster and truthful: audio jobs run two at a time where a single lane idled most of the machine, the waveform pass draws in seconds with progress that follows the real work, and a queued job's stated wait is measured rather than carried over from a slower era.",
			"A creator's home feed carries their own published posts and released Works now, entering under the same filters, sort, and access rules as the entries of the people they follow, so a creator who follows nobody reads their own work rather than an empty page; and the creator page's timeline renders the feed's tiles, where its own card family fell back to a bare question mark for a name.",
			"A shared link previews now: the site's card and description ride the served head, and each page's browser tab carries its own title, where one static title answered for every route. The card names the site, not a Work; the pages ride a static origin, and the head they share cannot describe the Work behind one link.",
			"The Work page stopped rendering absence in its unfinished states: a free Work with no thumbnail, read signed-out, keeps its media card standing, where a collapsed frame clipped what sat inside it; and a previewed unreleased Work carries the editor's silhouette into the Record (the fileless video, the track before its file, the build before its files), where a slot answered nothing.",
			"A music or spoken-audio Work's page gives its media a stage that fills the frame now: the waveform, normalized to the track's loudest passage, stands at full height as the page's reading surface, the transport sits pinned at the foot, and a song's lyrics open as a scrolling column beside it.",
			"The save shim inside a hosted browser build got the fixes its first live proof found: a first visit boots where a held storage connection blocked the build after it downloaded, presence beats attach again so played time accrues while a game runs, and a save restored from the cloud reaches the engine in the shapes it reads.",
			"The Creator side's Works table carries Media Status now, a video row showing the per-variant chips its Manage tab does (the original, the audio rendition, the ladder), and the Release Date column edits in place: release now, set a schedule, or clear one, without opening the Work.",
			"The Work editor's Kind select leads the Manage tab now, the kind deciding what the tab's machinery is, and the View As row keeps its place through a preview with room for its labels, where a squeezed control wrapped them.",
			"A fileless draft receives its first file in the frame the page holds for it now, the drop zone moved from the Manage tab's form into the Work placeholder itself, and the Work page's tab groups hold their tallest panel's height, so switching a tab no longer moves the page.",
			"The Work page's store panel composes beside the product image now: the mockup owns one column at the composition's full height, the pickers and the price own the other, and the buy door spans both at the foot; the price is on screen the moment the panel is, so picking a variant never moves the layout.",
			"The creator cards in signup carry the creator's actual Badge ladder now: the rungs render as chips with their marks and monthly amounts, hovering a rung states its perks, and giving follows the creator, where a Back button used to stand; tapping a lit chip steps off while the follow stays.",
			"The meadow behind the signed-in pages receded: it renders softer and blurred now, so the pages scroll over it as distant texture, and the vines that crossed the content column are gone.",
		],
	},
	{
		version: "2026.10.26",
		date: "2026-10-17",
		lede: "Projects are edited at their own addresses now, posts are edited in place, and the processing queue states where an upload stands and what its wait is.",
		entries: [
			"A Project is edited at its own address now, the model the Work page runs: the public URL is the editor, with pencilled title, tagline, description and publish field, the thumbnail uploading in place, and the member shelves living on the page where the Creator side's edit form used to hold them.",
			"Filling a Project's Works list became a multi-select table, whose rows click to toggle and whose one confirm adds everything ticked, and sorting offers Manual, Release Date, Original Release Date, and Alphabetical; Manual is the only real order, and the grip is the only way to change it.",
			"A draft Project's page stopped rendering for every visitor who held its URL, where the server had never checked publication: it answers 404 now, as a private Work's does.",
			"A post's page carries its body in the card now: the byline, title and record strip sit above it, the votes and stickers below, so the border wraps the writing rather than the whole page.",
			"A creator who opens one of their own posts from the Creator side lands on the post itself, editable in place with the pencils and the publishing machinery beside it, where a separate editing form used to answer.",
			"Retitling re-derives the address, for posts and Works both, with the trailing publicId unchanged, so every link naming the old slug keeps resolving.",
			"A Work named in a post's body renders its card beneath the text; linked Works are done away with as a first-class field, the links are read back from the body, and each Work arrives through its own gates, so an embed is a citation and a gate stays a gate.",
			"Processing media became one queue that describes itself honestly: video and audio line up in a single lane rather than two queues racing for the same worker, and the position a waiting job reports is rewritten at every change in the lane.",
			"A waiting job now says what stands ahead of it beside what it is expected to take, and audio reports its progress as it runs, the way a video's ladder always did, where a burst of uploads had left an estimate holding a figure reality never met.",
			"The Work page's layout was reworked: the Details tab leads with the release dates above the description, a second release date rides under the byline, a hairline divider sits above the two-column record, every pencil sits beside the field it edits, and a description past a readable length folds behind a Read more.",
			"The editing banner is gone from the Work page; the Manage tab leads, and its View As row previews the page as an unlocked user, a locked user, or signed out, where a slider used to imagine an amount.",
			"Every kind of media on a Work's page sits in one card derived from the video layout, and the card holds a definite width, so the page stops jumping as a video loads.",
			"The meadow came to the signed-in site: the pollen, the woven side vines with their bees, and the grassy floor now paint behind the signed-in pages, the Creator side included, always beneath a Work's or a Post's own surface and never riding across one.",
			"The Settings pages gained width, their toggle descriptions wrap instead of clipping, and a tab visited this session holds its place while another is read.",
			"A thumbnail frame saved from a video answers in a fraction of the sixteen seconds a save took: the image's safety scan reads the bytes already in hand rather than pulling the stored file back out, and a moment picked mid-video extracts directly instead of probing the whole original.",
			"The signed-in footer sits at the bottom of the viewport now, even where a page runs short.",
			"The Creator player asks for the work's rewritten HLS address now and never the raw storage one, where a saved Work's player could request a file it had no way to open.",
		],
	},
	{
		version: "2026.10.25",
		date: "2026-10-16",
		lede: "Badges are purchasable from every creator's page now, the Badges page took the subscription page's place, and audio keeps playing across the site in a footer bar.",
		entries: [
			"A creator's Badge ladder became a purchase surface on every page that carries one, Anthers' own page included: a visitor picks a rung, adds it to the basket or buys it right there, signed in or out, and the give card priced by the retired budget model is gone. An upgrade is charged as the difference it is, and Badge money settles through the monthly distribution.",
			"The Badges page took the subscription page's place at /badges: the ladder Anthers issues leads the page with a breakdown of where its money goes beside it, the Badges the account holds from other creators sit under it, and the month's accounting reads as a table now, where a pie chart used to carry it. The old /subscription address redirects.",
			"Listening follows the account around the site now: pressing play on music or spoken audio hands it to the footer bar, which stays put through navigation, and the Work page's player mirrors it. That behavior is an account-level setting, on by default, and a signed-out visit, an embed, or a preview on the Creator side still plays inline.",
			"The music on a Work's page got the transport it was missing: skip back and forward around a large play button, keyboard shortcuts, a waveform drawn to match its space rather than stretched fat, and a lyrics card that folds away when it is not wanted.",
			"A track can be heard while it still processes now, served as its original behind the same access check and metering every stream runs; and where no player can fill the Work's place yet, the place itself holds a shaped placeholder, so the page stops jumping when the file lands and processing starts.",
			"The desktop app signs people in without leaving the window now: the address is typed, the emailed code is spent in the app, and the session it opens is revocable per device from Settings. The handoff to a browser remains for signing in with Bluesky.",
			"A credit's kind states the copyright boundary it draws now: a creator's editor offers Created and Generated, the retired Licensed type is rewritten where it named somebody and dropped where it named nobody, and the badges a user sees on a Work keep AI as the word for machine-made contribution.",
			"The sticker picker opens over the page now rather than pushing it down: a pill beside the votes opens it, the rows run smallest to largest, and each row names what the Sticker directs and how many of that denomination the account's allowance still affords, so the giver no longer divides a remaining balance in their head.",
			"Every field on a Work's page shows its full structure at every value now, an unfilled one wearing a fitting placeholder, so the layout is the same from Work to Work and nothing hides a place worth editing; and the Rating tab is the rating table itself in both views, answered in one act, with its two grid answers named None and General.",
			"The topbar's light and dark switch became a theme picker: an icon dropdown in the corner utilities, grouped into Light and Dark, with the catalog's one theme named and the active choice marked. The logged-out navigation's two doors changed order, Log In leading and Sign Up Free closing the corner.",
			"The Resources landing was rebuilt around its audiences: one band each for users and for creators, one for what Anthers does with its own money, opening on the media-month calculator and the money-flow drawing, and the page returned to the navigation it had left while the rebuild was under way.",
			"The post page took the bordered-card treatment: a post reads inside a card now, the creator's name sits above the title, the vote buttons carry their counts, and the record's Taproot link rides the header.",
			"The Creator side's tables caught up with one another in the same pass: the Posts page joined the Works and Projects pages as a table, a row's description sits in its own column beside the title, and a Project row's thumbnail opens the Project, as a Work row's already did.",
			"The Work editor's thumbnail section was rebuilt without losing the creator's place when the page's height changes, and the sidebar's mode toggle moved onto the sidebar's own edge, its two modes reading User and Creator.",
			"The public roadmap's cards were corrected against what shipped: traffic analytics reads as launched, and the copy on three cards claims only what a skeptic can check.",
		],
	},
	{
		version: "2026.10.24",
		date: "2026-10-15",
		lede: "Traffic became a first-party measurement described exactly, a calculator joined the resources, and a Work's page is the one editing surface.",
		entries: [
			"Anthers measures its traffic with its own first-party analytics now: page views and feed-card impressions are counted in Anthers' own tables, apart from the attention pipeline that pays the Time Pool, so a page view and a play are different figures and stay that way.",
			"The measurement carries no cookies, no account, no identity, and no IP address: a session's visits ride a random label generated per tab, which is never sent as a cookie and is gone when the tab closes, and raw rows are deleted after thirty days into page-level totals. The Privacy Policy describes exactly this now, and its Cookies section names the label the measurement rides.",
			"Creators see where their traffic comes from on the Creator side now: visits per day across their own pages, split into direct, search, social, and other referrers, read from the same tables with no new collection of any kind.",
			"The media month calculator is live at /resources/media-month: a user assembles a month from a video subscription, a music one, storefront purchases, direct support, and the free ad-supported line, and reads two itemized receipts side by side, what their money does today beside what it would do on Anthers, with a marker wherever a platform's figure is not published.",
			"How money moves through Anthers is drawn as a resource now, in percentages: the three ways a person's money arrives and every way it leaves, card processing at cost, half of an Anthers subscription to the Time Pool, the remainder to the charitable programs, and creator money passing through in full. It replaces the projections resource, which left the public site while the plan is still settling.",
			"A Work's page became the one surface for every kind now: a creator edits the Work at its own address, with the mode banner, the centered byline strip and the two-column record, a video carries Info and Showings tabs, and a user's page of any kind is the same tabbed record, with the per-kind linear pages and the goods two-up retired.",
			"A video, spoken audio, or music carries creator-authored chapters now: every timestamp the creator typed into the description is a cue, the timestamps render as links that seek the player, spoken audio and music list the chapters in the transport, and video adds a segmented seek bar. A timestamp in a review body renders the same way, and a ?t address opens the Work at that moment.",
			"A basket holds items from several creators now: the rule that wiped it when a second creator's Work went in is gone, the charge settles the creators together, and each creator's share moves out at completion.",
			"A merch order quotes itself in the store panel now: with a color and size picked while signed in, the panel names the discounted goods, the shipping, and, from the buyer's saved billing zip, the tax-inclusive total. A buyer without a saved address sees goods and shipping with tax calculated at checkout, and a signed-out buyer sees no quote, since the quote prices account facts.",
			"The Bookshelf carries its continue-reading rail now: where a user stopped is kept as they read, so the rail surfaces each unfinished book, comic or text at the place to pick up, and the spines' progress ribbons read the same record.",
			"Hover previews gained their stops now: a Media & Play settings row turns the inline playback off entirely, and sound is the viewer's gesture rather than the hover's, a preview always beginning muted, with a speaker button on the preview and a remembered setting for audio on hover previews, default off.",
			"The status page was rebuilt with a memory: an overall state banner, uptime bars sampled every five minutes, and an incident log, where it used to answer only about this moment.",
			"The Activity & Data tab's history answers in a picture now: one bar per day of the billing period, stacked by creator, above the row record the Privacy Policy points at.",
			"The Creator dashboard carries a Schedule panel now: every scheduled release and post on one soonest-first list, each row naming its kind, its date, and the editor where the schedule was set.",
			"The last subscription surfaces carrying the retired budget-allocation model let it go, so a subscription reads as what it is: one amount, pointed one of two ways.",
			"Refund records keep up with the live Stripe API now: a charge.refunded event that arrives without its refunds list reads the facts from the charge itself, where the first live refund had silently dropped both the refund id and the transfer reversal.",
			"Names across the site were swept into title case, so the older pages agree with the rule the newest surfaces were written to.",
			"A card's creator name is its own link now, on the feed tiles and the Work and Post cards, and it leads to the creator's profile rather than the card's target.",
			"The signed-in sidebar's selected filter rows carry the navigation's treatment now, where a soft yellow sat nearly invisible on the light theme.",
			"Turning a page while the book is still opening no longer freezes the ebook reader.",
			"Every promoted release carries the signed web bundle the desktop pins, retiring the separate web-v release channel.",
		],
	},
	{
		version: "2026.10.23",
		date: "2026-10-12",
		lede: "A book is readable on Anthers now, a video carries captions for the first time, and the Creator side's Works and Projects pages became tables.",
		entries: [
			"An ebook Work takes an EPUB now: the book's text and images are ingested into private sections that serve only through the same access ladder every stream runs, and a reflow reader built on the vendored foliate-js engine renders them, so the type flows to the window it is read in.",
			"A video carries captions now, and a creator supplies them: the Creator side's Work editor gained a captions panel, a track's WebVTT is validated as it attaches, and the player offers the cues beside its other controls, served behind the same access check the video itself answers.",
			"Hovering a feed tile plays the Work inside its frame now, muted and in place, and the preview counts as an ordinary open play: its seconds earn a creator and spend Public Access exactly as an opened play does. It rides a deliberate hover only, one tile at a time, and plays only where the Work is open anyway: a gated tile keeps its poster, a blurred one its blur.",
			"Where a video carries an adaptive ladder, the quality menu now offers the original as an opt-in alternative, and a rung click returns the player to the ladder's variants. On the Creator side, a video's original plays while its ladder encodes, so the page answers with the player rather than a processing block, and the thumbnail's frame is picked from that same player.",
			"The Creator side's Works and Projects pages are tables now, in the shape YouTube Studio's Content tab reads: tall rows carrying a thumbnail, visibility, status, upload date, and counts as columns, sortable by header click and filterable from the signed-in sidebar, with a Projects row carrying the works its project holds, each opening on the Work's Edit page.",
			"The Library holds two lenses beside the music player now: the Bookshelf draws text, ebook and comic Works as spines aligned to a shelf line, with a reading-progress ribbon on the paged ones, and the Channel Guide reads a video collection like a TV guide turned on its side, the channels in columns left to right by name, each column one creator's videos stacked newest first.",
			"The signed-in sidebar carries a structure shared across its pages now: Lenses rows on every tab, live where a lens is built for the page and grayed as Coming Soon where it is not, and shared Type, Tags and Access filters beneath a persistent divider. The Feed's Bookmarks strip retired with the change; saving remains the one keep action.",
			"A Work's media is managed in place now: a creator can replace a source, sweeping the files the replaced version left behind, take a never-released Work back to an empty draft, and cancel a pending or processing media job rather than wait it out.",
			"The upload page states what Anthers accepts beside each picker now, one set naming the video codec pairs, audio, the paged kinds' sources, and images, and the refusal for a source outside it says the same words. A source whose codecs can travel is remuxed into its native container without re-encoding, so an MKV or OBS capture publishes as it stands.",
			"A retried upload finds its own session again, by the file's digest carried end to end: a relaunch names the digest at open and receives that session's plan, sends only the parts still missing, and the file is confirmed by the same digest at completion.",
			"Video encodes run several times faster: the worker holds two dedicated vCPUs where a real transcode crawled 55 minutes on a shared one, and the ladder's variants encode with x264 veryfast, measured two and a half to three times faster on the tall rungs and visually indistinguishable at the job's bitrates.",
			"The queue that processes media stopped three failures seen in production: a job no longer encodes the same file twice after its expiry, an exited encoder's drained output no longer writes progress past a job's own completion, and a deploy's graceful stop no longer spends one of a job's resume allowances.",
			"Holding a creator's Badge follows that creator now, at both places a holding is written, and canceling it never unfollows; a follow leaves only by the account's own act.",
			"An image Work carries a description the creator authors beside the picture, and the post editor's insert flow asks for one the moment an image is in hand; the description is announced on the Work page and in rendered post bodies.",
			"A Created credit's missing-contributor warning appears when a save is attempted now, rather than the moment the box is ticked, and any edit to the credit rows silences it again until the next attempt.",
		],
	},
	{
		version: "2026.10.22",
		date: "2026-10-11",
		lede: "A video plays the moment it is published now, and an upload is a session that resumes rather than a file that starts over.",
		entries: [
			"A released video plays the moment it is published: its stored original serves, behind the same access check and Public Access metering every stream runs, so publishing no longer waits on an encode. Where a ladder of adaptive variants exists, that stays the offered experience, the original underneath for a later quality menu; a creator's own preview of a finished video plays the same way.",
			"An upload is a resumable session now: the bytes go straight to the storage network in parts the creator's browser can retry individually, so a dropped connection no longer starts a large file over, and a session left unfinished for three days aborts itself, because held parts bill.",
			"A Work can be drafted with nothing but a type and a name, so a failed upload costs nothing typed beside it, and an empty draft can change its kind, with the rating read against the kind that then holds.",
			"A comic or a book is an ordered set of sources now: one PDF, several each contributing a contiguous run of pages in the set's order, or page images directly, where one JPG or PNG leaf is one page. Pages number across the whole set, files are added, removed, and reordered from the Work's own page, with each change re-rendering what it touched, and the pickers take page images beside PDFs.",
			"A comic or book's PDF may weigh what a video's may, at 2 GiB: the old ceiling was the render pass's disk budget rather than a rule of the storage network.",
			"The signed-in home page is just the feed now: one full-width run of wide tiles, with the Discover Projects section and the creator suggestions gone. And a feed that stops is a feed that ended: the timeline walks on behind a Load more button, where it used to end flat at the hundredth post, indistinguishable from running out.",
			"A buyer may keep one billing address: saved and cleared only in account settings, stored on their Stripe customer rather than on Anthers' servers, prefilled into checkout read-only and never offered to save there, with shipping still per order. The Privacy Policy carried the disclosure before the first address ever saved.",
			"The Creator side's Catalog page split in two: Projects and Works are their own pages now (/studio/projects and /studio/works, the old addresses redirecting), each with its own New button. The Add a Work picker picks existing Works rather than minting a bare one, and the credits section warns about a missing contributor at its rows only, where a page-wide alert used to duplicate it.",
			'The top-level marketing pages had a voice-and-fact pass: the supporter card no longer promises gated interactions or purchase discounts, "every dollar funds" and "in full" carry the half rate and the at-cost card cost, the federal exemption states itself as an intention only, and the FAQ names the built fourteen-day hold rather than "Stripe\'s schedule".',
			"The pay-comparison rows were rebuilt from each platform's published rates: Ghost's current plans, itch.io's share as a creator-set default, YouTube's split, Patreon's flat rate, Substack's fee priced in, and Steam's crossing point computed from the card rate. The monetization calculator's example receipt now nets directed support against the card fee it rides.",
			"The supporters page no longer says the platform is closed, and the browser-game rows describe what exists honestly: a game embedded from a creator's own host, Anthers' own serving not yet built.",
			"The worker's CPU alert reads as a saturation notice now: a pegged graph is the component's healthy shape while media is queued.",
			"The jobs that process media stopped holding whole files on the worker's disk: the transcode uploads each variant the moment it finishes and reads its source in place, as do the ladder encode, the safety scan, and the audio and ebook jobs, and a daily sweep clears the run prefixes nothing is waiting on. A burst of video uploads that filled the worker's disk set this off.",
			"The sign-in card holds its size while the hint under the field changes, so typing a handle no longer stretches the card taller and shorter, and the Continue button keeps a line of air.",
		],
	},
	{
		version: "2026.10.21",
		date: "2026-10-10",
		lede: "The records behind the pages open from the pages now, and the money plan's hierarchy reads the way its ledger runs.",
		entries: [
			"Every kind of record that has a page now carries a link to itself beside it: a Work, a Post, a Project, a comment, or a Review names its record's address on Taproot, the public record explorer, and every user of the page sees the link, signed in or not. Votes and follows carry none, because neither has a page of its own.",
			"The support model's hierarchy reads as it is everywhere now: Programs is the parent line, and Free Access and Free Storage sit inside it as the programs they are. The Admin Console's plan table and its flow diagram draw the corrected shape, and the copy on the FAQ, legal, signup, and economics pages says the same thing.",
			"The Resources landing came off the logged-out header, the mobile drawer, and the footer navs ahead of the page's redesign; the page still answers at /resources, and the links to it inside other pages stay.",
			"The Admin Console's Infrastructure tab carries an Email Library now: every standard and automatic email Anthers sends, cataloged in one place and previewed with placeholder data rendered from the templates the product itself sends with, and any template can be test-sent to a real inbox one at a time.",
			"The Feed, Library, and Discover items in the signed-in navigation read as rows again, and the grips that drag them into a new order actually drag.",
		],
	},
	{
		version: "2026.10.20",
		date: "2026-10-10",
		lede: "The signed-in feed's filters work now, and the Financial Plan edits like a worksheet.",
		entries: [
			"The signed-in feed's sidebar shows only what the feed honors now: a Bookmarks list listing the posts the account saved, access and Work Type filters, and a tag search that gathers several tags at once. Each filter actually filters the feed, carried in the page's address and applied before the page fills, so a filtered page is a page of matches.",
			"The Following and New Releases shelves, which sorted nothing, are gone; the feed opens with its own heading, and the how-it-works link sits beside it rather than in the sidebar. The Feed, Library, and Discover items carry drag handles, their order persists to the account, and the top of the order is where a signed-in visit to the home page lands.",
			"A text Post's tile reads like a post now: the band carries its opening, and the card beneath shows its title with a shorter excerpt, where an eyebrow and an empty card used to sit.",
			"A physical Work's tile shows its store rather than a lock, the creator's thumbnail or the store's first mockup with a from-price badge where the lock chip stood, and a goods Work's card on a profile or a Project shows the same face. Gated goods still lock, like any gated Work.",
			"The Admin Console's Financial Plan table is always editable now: inputs sit in the cells, each row saves as its fields change, a Save chip reports the unsaved rows, and an invalid field blocks only its own row. A background refresh no longer tears the page down mid-edit, and phases can be added, removed, and given their own share overrides.",
			"The plan's flow diagram reads in three columns now, revenue, then the obligations, then the spending each stands over, with the granular figures drawn from the shared model and an over-spent phase printing its overruns in red. A radio at each table row picks the phase the diagram draws.",
			"A drifted record's diff on the ATProto Records page reads field by field: differing fields first, Anthers' copy beside the fetched record's, where two raw JSON blocks used to sit. The comparison is the drift badge's own, so the two cannot disagree; other findings keep the raw view. The console's sidebar holds still while its section scrolls, and Job Queues renders last on the Infrastructure page.",
		],
	},
	{
		version: "2026.10.19",
		date: "2026-10-10",
		lede: "The store pages read like a shop now, and sharing never stops to argue.",
		entries: [
			"A Work's record — credits, stickers, reviews, announcements — now sits in a column beside a goods Work's store panel instead of under it.",
			"The store panel's pickers are labeled Variants: every size a Work carries shows from the start (one the picked color doesn't offer greys out), the mockup keeps to its space, and the always-visible list/shipping/tax box waits for the saved-address decision rather than restating what the size buttons already say.",
			"Share opens a modal that always offers a copy — a gated Work's link is worth sending, to point someone at something they might buy — and upgrades to the watching link where the Work allows one.",
		],
	},
	{
		version: "2026.10.18",
		date: "2026-10-09",
		lede: "The shirts wear their own pictures now.",
		entries: [
			"A physical Work's page shows the product: the store binding carries each color's mockup from Printful — the shirt in the color you're pointing at, swapped when you pick — pulled from the store so a dashboard change is all a picture update takes.",
		],
	},
	{
		version: "2026.10.17",
		date: "2026-10-09",
		lede: "A Work that can't be streamed no longer borrows the rules built for the ones that can.",
		entries: [
			"A physical Work's page now reads without an account, exactly as an account sees it: the store panel stands where a player would, with the color and size pickers and the store's own prices, and creating an account is asked only at the buy door. The access table still gates the page, and a purchase once made no longer closes the store — a shirt is a shipment, not an unlock, so a buyer may buy again.",
			'The free-account card\'s copy lost "to watch" — the sentence stands over music, comics and essays as well, none of which are watched.',
		],
	},
	{
		version: "2026.10.16",
		date: "2026-10-09",
		lede: "The shirts went on sale on their Work pages, and storage started measuring what accounts actually hold.",
		entries: [
			"Anthers' own shirts went on sale on their Work pages: the page carries color and size pickers and prices the shirt at the store's own list, with a held Badge's discount applying to the shirt's price at checkout. Shipping is Printful's charge, priced at checkout and never discounted, and every order rides the store's carbon-offsetting delivery option.",
			"Printful prints each shirt on demand and ships it straight to the buyer; the purchase keeps the order's record, and the tracking arrives there as Printful reports it. A returned shirt cancels its print order wherever Printful's own states still allow the cancellation.",
			"A creator's storage reads on the dashboard now: how much the catalog and the kept files hold against the held rung's allowance, for every account. Keeping files past a storage obligation's end is an election the creator states, and the claim-aware sweep watches the deadline.",
			"A renewal's invoice carries the month's metered overflow at the object store's own rate, with no mark-up, so the ruled shape the pricing copy describes is the one the money follows.",
			"Notifications arrived as a feed and a bell: engagement with a creator's own works, and publishing from creators a user follows, with the kinds of notices a creator receives chosen per group rather than fixed. Money keeps its own receipts instead.",
			"A payout that left Anthers now emails the creator it reached, naming the amounts, at the moment the transfer landed.",
			"The credits a creator gives a contributor have their own Creator panel, and its identity field suggests handles as the creator types.",
			"The signup page wears the dark palette and the banded rhythm the site's other top-level pages read as.",
			"The ATProto Records page fetches its records from the right paths again, and the infrastructure navigation no longer highlights two sections at once.",
			"The status page's heartbeat reports again, and the queue check inside it can no longer run long past its own timeout.",
		],
	},
	{
		version: "2026.10.15",
		date: "2026-10-07",
		lede: "The Badge Maker: a creator's own Badge art, drawn from a catalog of nearly ten million icons and credited to the artists who drew them.",
		entries: [
			"The Badge Maker is live, and it is the one place a creator makes a Badge: the name, the monthly amount, the perks, and the art. The old ladder editor's small set of preset emblems is gone; a rung's emblem is picked from the Noun Project catalog through a live search, or uploaded as a creator's own file.",
			"The catalog search suggests visually similar icons for the rest of a ladder, so a set of rungs reads as if drawn by one hand. Every catalog emblem shows its artist's name in the picker, and a supporter who flips a Badge over on the creator's profile reads the same credit.",
			"A composed Badge image is built on Anthers' servers at save time. The icon file itself is never downloadable from here, and a rung a creator has not touched yet wears one of Anthers' own Badge designs until they give it an emblem of its own.",
			"Perks are a new part of a Badge. A creator tags what a rung carries beyond access, from four plain categories (a physical good, a service, community access, or recognition), each with a plain-language explanation, and access to gated works is added automatically.",
			"Storage moved onto a ruled ladder: the free allowance is 25 GiB across a creator's catalog and their kept files alike, each Badge rung bundles more, and past it a creator pays the object store's rate with no mark-up. The half-again mark-up retired, and the FAQ, legal copy, For Creators and signup pages state the ruled shape.",
			"The Admin Console gained the financial plan as an editable projection from launch to inflection 1, with the budget shares beside it and the flow diagram a phase's numbers draw.",
		],
	},
	{
		version: "2026.10.14",
		date: "2026-10-07",
		lede: "The emails keep their palette on a phone set to dark.",
		entries: [
			"Email from Anthers keeps the palette it was written in on a phone set to dark mode. The messages were written entirely in the light theme, and the mail clients that re-theme mail for a dark reading setting were washing them out; the messages now say so, and the clients that honor it leave them alone.",
		],
	},
	{
		version: "2026.10.13",
		date: "2026-10-07",
		lede: "Email receipts for every transaction, on both sides of a sale.",
		entries: [
			"Every purchase arrives with an itemized receipt: what was bought, the sales tax added on top, and the total the card was charged, one receipt per payment even when it covered several works. Refunds are receipted the same way, and a monthly support payment earns a receipt naming the creators it reached.",
			"Creators receive a copy of every sale and refund on their work, emailed to their account address. The emails are on by default while volume is low, and a switch on the Creator Settings page turns them off for a creator who has outgrown them.",
			"A transaction that predates receipts can have its receipt sent retroactively; the platform's first live purchase was receipted this way the day this shipped.",
		],
	},
	{
		version: "2026.10.12",
		date: "2026-10-07",
		lede: "A rename that settles what the record of shipping is called, and a basket card that reads like its creator.",
		entries: [
			"The changelog is the release notes now. The page and its address use what GitHub calls them, /release-notes, and the old /changelog address redirects there with its deep links intact. The name was chosen because changelog and changelist sounded too much alike to keep apart; the raw, unedited list of every commit still lives on each version's GitHub release, one click from every entry.",
			"A release's notes are now part of shipping it: a release whose notes are missing cannot deploy, and the notes of the two releases this one follows, 2026.10.10 and 2026.10.11, arrive with this one as backfill.",
			"The basket's items sit under the card of the creator they belong to, so a basket holding works from several creators reads as one group per creator rather than one undivided list.",
		],
	},
	{
		version: "2026.10.11",
		date: "2026-10-07",
		lede: "The release that can say something broke: a status page, an error tracker, and limits on the doors that had none.",
		entries: [
			"A public status page at /status answers what is working right now: the site, the API, the database, storage, and email, with links to the release notes and the roadmap, so an outage question has a place to be answered without asking anybody.",
			"Errors the site itself hits are captured now. A browser beacon hands a failure to the server, which records it, redacts anything that looks like a credential, folds duplicates together, and raises an alert when the same error keeps happening. Before this, finding out meant somebody thinking to read logs.",
			"Every open door (signup, sign-in, uploads, and the public reads) runs behind a shared rate limit, so traffic that arrives in bulk is slowed by itself rather than taking the platform with it.",
			"The health endpoint tells the whole story: each dependency's state alongside the deploy's commit and version, and the server reports its own heartbeat, so a machine that stops reporting is a fact somebody sees rather than an absence nobody notices.",
			"Creators hosting browser builds got the serving half of the cloud-save design: a hosted build's saves round-trip through Anthers' storage, and threaded builds play on an isolation page so a thread's workers cannot collide with the page that opened them.",
			"The Work Edit page uses its width, and the dates a Work carries sit together instead of scattered.",
		],
	},
	{
		version: "2026.10.10",
		date: "2026-10-05",
		lede: "Getting paid, and the machinery that reads its own state honestly.",
		entries: [
			"Creator Payments is where a creator sets up payouts: connecting a Stripe account, seeing what Anthers holds and what has settled, and reading the ledger of what moved. Every newly connected account's payouts start on a manual schedule, so money arrives on a person's review rather than on a default nobody chose.",
			"Connected-account flags reconcile from Stripe on every read, so a webhook that arrives late, or never, cannot leave onboarding stranded half-finished.",
			"The locked preview and the purchase panel sit together on a Work page, so a buyer sees what they are buying and how to buy it without the page hiding one behind the other.",
			"Every dollar figure the site quotes is read from the ladder rows the database holds, rather than from copy that could drift from what the checkout actually charges.",
			"Issue reports have a public intake at /issues, separate from the statutory paths: a page, a database table, and a queue in the admin console, for when the site itself misbehaves.",
			"A post's content is stored as markdown rather than HTML, so what the editor wrote is what is stored, and rendering decides presentation.",
			"Checkout kept its form, gained a split receipt, opens the address step by default, and takes cards only, matching how the account's payment methods are narrowed.",
			"Operators got three tools for corrections: an ATProto drift report with re-sync, the ability to correct a Work's listing, and a ladder-rows surface that serves the copy the site reads.",
		],
	},
	{
		version: "2026.10.9",
		date: "2026-10-04",
		lede: "Housekeeping in the open, most of it where a visitor will never meet it.",
		entries: [
			"The copy spells nonprofit as one word, the way Anthers' style guide already said it; a handful of pages still carried the hyphen.",
			"Operators reading a failed job in the admin console can expand and copy its full error text, rather than squint at a truncated line.",
			"The billing layer stopped treating Anthers' own creator account as a special case: it is an ordinary issuer now, collected and paid like any other creator's.",
		],
	},
	{
		version: "2026.10.8",
		date: "2026-10-04",
		lede: "Found the hard way, in the middle of a real purchase: a basket belongs to the buyer, not the browser.",
		entries: [
			"A basket follows the account that holds it rather than the browser it was built in. A second account signing in on the same computer no longer inherits the first account's pending purchase; the basket lives on Anthers' server now, scoped to the account. A signed-out browser's scratch basket still works, and it merges into the account at sign-in, after which the browser holds nothing.",
		],
	},
	{
		version: "2026.10.7",
		date: "2026-10-04",
		lede: "The basket's checkout met its first real use, and this release is what that use turned up.",
		entries: [
			"The basket's checkout no longer starts itself over while a buyer is filling it, which used to wipe the card and address mid-fill along with any tax it had already worked out. Only a genuine change to what the basket holds starts it over now.",
			"Sales tax on the basket fills itself in from the billing address. The calculate-tax button is gone: a complete address resolves the receipt's tax and total on its own, a half-typed one does nothing, and the only button left on the checkout is the one that pays.",
			"The basket page is two columns now: what is being bought and its receipt on one side, the address and card that pay for them on the other. On a phone they stack to one column: items, receipt, checkout.",
		],
	},
	{
		version: "2026.10.6",
		date: "2026-10-03",
		lede: "The purchase funnel found its shape: everything goes through the basket.",
		entries: [
			"Every purchase goes through the basket. A Work page's own checkout form is retired, so buying runs one consistent flow with the receipt on it, wherever the purchase starts.",
			"Beneath that, the billing half of an account split from its preferences, groundwork for the Badge model that stores what somebody supports rather than recomputing it.",
		],
	},
	{
		version: "2026.10.5",
		date: "2026-10-03",
		lede: "One button said more than checkout did.",
		entries: [
			"The address step's button is named for what it does now: it calculates sales tax from the address typed. It never saved the address, and the old label implied that it did.",
		],
	},
	{
		version: "2026.10.4",
		date: "2026-10-03",
		lede: "Two fixes, both to doors a buyer walks through.",
		entries: [
			"A checkout could read its total out of Stripe's currency-formatted amount string and quote a charge of NaN dollars at the buyer. Totals are read from the raw unit figure now, so the number on the receipt is the number the bank sees.",
			"The login field takes a Bluesky handle now, routed through the Bluesky flow, where it previously insisted on an email address.",
		],
	},
	{
		version: "2026.10.3",
		date: "2026-10-03",
		lede: "A quiet release: the release notes learned to group by month, and the Badge model landed.",
		entries: [
			"The release notes group by month, with each numbered release named on a divider inside it, so a month's releases read together.",
			"The Badge model landed in the database: a level of support somebody gives a creator, set in dollars at any amount, stored rather than recomputed from giving history.",
		],
	},
	{
		version: "2026.10.2",
		date: "2026-10-03",
		lede: "The month creators were paid, and the machinery that keeps money that comes back honest.",
		entries: [
			"Creators were paid for the first time. Settled earnings move to a creator's own Stripe account after a fourteen-day hold, and the Creator Payments earnings panel shows what is held and what has moved.",
			"A payment dispute can be contested deliberately rather than only recorded: evidence is assembled from what Anthers honestly holds, the submission names its stakes before it happens, and money that comes back to a buyer after a creator was paid is netted against that creator's next payout, floored at zero and never billed.",
			"Signup copy leads with what is free: no card, no trial, nothing to cancel. Pages that described an account as an email address and a handle now say what signing up actually is: an identity, or a Bluesky account brought along.",
			"Every dispute is recorded, and the ones that need a person are flagged, where before only the exceptional ones stood out.",
			"The automated-test account is invisible on every public listing, so one fixture stops turning up where a real user can meet it.",
			"The footer gained a Development column and a calmer layout, and the navbar's logo gave up its hover chrome.",
		],
	},
	{
		version: "2026.10.1",
		date: "2026-10-02",
		lede: "The pre-launch gate came down, and signing up is open to everyone.",
		entries: [
			"The site's password gate is gone, and Anthers opens freely to signups. The door keeps bots out without a third-party captcha in the funnel: the browser solves a short proof-of-work on submit, a second or so, and proves nothing to anybody but Anthers.",
			"The signup page is /signup now; the old /subscribe address redirects there, and nothing in the flow calls itself a subscription, because nothing on Anthers is one.",
			"The public reporting page lives at /abuse, and it stopped describing itself as only for illegal content. A person reporting spam or harassment without an account could already use that form, and the page now says so.",
			"Reports of a security issue have a dedicated security@anthers.org address, stated where a researcher would look for it.",
			"The release notes exist, and every release's full commit list is published on the tag it shipped under, generated by the deploy job itself.",
		],
	},
	{
		version: "2026.10.0",
		date: "2026-10-02",
		lede: "The changes that landed between opening the release notes and the first calver tag.",
		entries: [
			"An emailed code is now the only way to sign in. No account holds a password, and nothing accepts one — sign-in, recovery and verification all run through the code Anthers emails.",
			"A profile's address is its handle. The separate Anthers username is gone, so a person is found at the handle they already own — an Anthers one, or a Bluesky one they brought — and a handle that changes keeps routing for ninety days while it settles.",
			"Comics open in a reader made for them. Panels are detected on each page and you can walk them one at a time, with the detection correctable page by page on the Creator side.",
			"Spoken audio plays in a player made for talk: skip back and forward, a listening speed that carries across works, and a place to resume. A video can be listened to the same way, as a podcast.",
			"The Library gained a video lens beside the music one, and the music lens learned to include spoken word when you ask for it.",
			"Reviews sort by helpfulness first, with the newest order still available. The recommended share can be read over all time or over a recent window, so a Work that changed after release can be seen to have changed its users' minds.",
			"An embed is a share link in a second shape. The Share button offers Link or Embed as peers, and the embed renders the same player through the same rules — a gated Work stays gated.",
			"Every charge now collects the sales tax it actually owes, in every state, replacing a flat illustrative rate — and the Books tools assemble what each jurisdiction is owed into a worksheet a person can review and file.",
			"Account suspension exists as a moderation action: recorded, reversible, and handled from a screen in the admin console alongside the earnings review it can require. A suspended account's works and posts go dark, its buyers keep their purchases, and money already owed holds for a bounded review rather than vanishing.",
			"Work credits are confirmed by the person they name. A credit is stored and published on the Work's record, and an identity credit a contributor has not accepted reaches only them and the Work's creator — never a stranger, and never as a bare DID.",
			"A Work now carries its original release date — when it first came out anywhere, not when it reached Anthers — and the catalog can sort by it.",
			"Account settings broke into four tabs: Account, Identity & Devices, Content & Safety, and Activity & Data.",
			"A rated Work's thumbnail is blurred in the Library as it is everywhere else, so a kind of content a user blurs stays blurred in their own library.",
			"The safety page's scan disclosure now names video alongside images, matching what the scan actually covers.",
			"Anthers started numbering its releases, and the number is visible in the logged-in footer — this entry is about the first one.",
		],
	},
];
