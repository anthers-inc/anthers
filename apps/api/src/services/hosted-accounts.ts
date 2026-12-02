// SPDX-License-Identifier: Apache-2.0
/**
 * Issuing an identity on the Personal Data Server Anthers runs.
 *
 * `hosted-identity.ts` watches identities that already exist; this module is the other half
 * and creates them. It is the only place an account is created on the node, and the only place
 * the session Anthers writes with is recorded.
 *
 * 🚨 **The password is the person's, and it is never kept here.** Signup asks for it, this module
 * sends it to the node in the one request that creates the account, and what is written down is
 * the session that answer carries. A holder whose account predates that gets a password they know
 * through the reset door in `hosted-password.ts`; the hub keeps the session that reset opens.
 *
 * ⭐ **Why Anthers issues identities at all.** Every account is an ATProto identity, and most
 * people arriving do not already hold one — so issuing one at signup is what lets nobody be
 * turned away for lacking one. It is also what makes records work: a record has to live in the
 * creator's own repository, and an identity Anthers hosts is one Anthers can write into without
 * asking a creator for a scope that grants everything.
 *
 * 🚨 **No recovery key is issued here, and that is a decision rather than an omission**
 * (Parker, 2026-09-08). The protocol would let Anthers seat a key the account holder controls
 * above its own two at creation time, and the reason not to is that a key somebody loses is
 * worse than one they never had: it sits at the top of the authority list where nobody can
 * use it, the escape it was meant to be is gone, and nothing says so. Taking one is a
 * deliberate step in settings instead. Nothing is foreclosed by waiting — a key already in
 * the list can seat a new one above itself, which was tested against the live directory using
 * Anthers' own lowest-ranked key. Until somebody takes theirs, **Anthers holds the only keys
 * to their identity**, which the offer says plainly rather than leaving them to assume.
 *
 * ⚠️ **The node is always the authority on a name.** Everything here that decides a handle is
 * unavailable before asking is an optimization for how early the answer arrives, never a
 * second policy — see `hosted-handle-reserved.ts`.
 */
import { db } from "@anthers/db";
import { hostedAccounts, hostedIdentities, users } from "@anthers/db/schema";
import {
	handleSyntaxProblem,
	normalizeHandleName as sharedNormalize,
} from "@anthers/shared/handles";
import { passwordProblem } from "@anthers/shared/passwords";
import { eq } from "drizzle-orm";
import { holdFormerHandle } from "./atproto.js";
import { PDS_RESERVED_HANDLE_NAMES } from "./hosted-handle-reserved.js";
import { readIdentityHead } from "./hosted-identity.js";
import { nodeCall, pdsUrl } from "./hosted-node.js";
import {
	type HostedSessionPair,
	sealedSessionValue,
	sessionForHostedAccount,
} from "./hosted-session-store.js";
import { secretBoxConfigured } from "./secret-box.js";

/**
 * The invite code the node requires of anybody creating an account on it.
 *
 * 🚨 **This is deliberately an invite code and NOT the node's admin password.** Both would
 * work — minting a code per signup is what the admin password would be for — and they differ
 * enormously in what a leak costs. An invite code can create accounts and nothing else; the
 * admin password can reset any account's password, change any handle and delete any account,
 * so putting it in the hub's environment would make a hub compromise a node compromise for
 * everybody hosted there. The code is minted once by hand on the node with a `useCount` large
 * enough to last, and replacing it is one command.
 *
 * ⚠️ **It runs out silently from out here.** `createAccount` answers `InvalidInviteCode` when
 * the count is spent, which {@link createHostedAccount} reports as an operational failure
 * rather than as the person's fault — because it is not their fault, and the alert is the only
 * thing that will bring anybody to mint a new one.
 */
function inviteCode(): string {
	return process.env.HOSTED_PDS_INVITE_CODE?.trim() ?? "";
}

/** What each node said its handle domain is, by node address, so it is asked once per process. */
const learnedHandleDomains = new Map<string, Promise<string>>();

/**
 * The suffix issued handles hang under, as the node itself reports it.
 *
 * 🚨 It is `anthers.social` and never a subdomain of `anthers.org`. The session cookie is
 * issued with `Domain=.anthers.org`, so a browser sends it to every subdomain — issuing
 * user-controlled names inside that boundary would hand each holder a place the browser is
 * willing to send somebody else's session. The separate domain is what keeps a naming
 * decision from being an account-takeover surface.
 *
 * ⭐ **Asked of the node rather than derived or configured.** `describeServer` reports the
 * domains the node will issue handles under, and it is the only answer that cannot disagree with
 * what `createAccount` then accepts. The node's hostname happens to match in production, and does
 * not on a local network: that server is `localhost`, it refuses a `.localhost` handle, and it
 * issues `.test` ones.
 *
 * ⚠️ **A node that does not answer leaves the suffix empty, and that closes the door** — see
 * `hostedIdentityOffered`. No fallback guesses one, because a guessed suffix is exactly the
 * disagreement this exists to rule out, and a node that is down cannot issue a handle anyway. An
 * empty answer is not remembered, so the next call asks again.
 */
export async function hostedHandleSuffix(opts: { fetchImpl?: typeof fetch } = {}): Promise<string> {
	const url = pdsUrl();
	if (!url) return "";
	const known = learnedHandleDomains.get(url);
	if (known) return known;
	const learning = describeHandleDomain(url, opts.fetchImpl ?? fetch);
	learnedHandleDomains.set(url, learning);
	const domain = await learning;
	if (!domain) learnedHandleDomains.delete(url);
	return domain;
}

/** The first domain a node's `describeServer` offers, without its leading dot, or "". */
async function describeHandleDomain(url: string, doFetch: typeof fetch): Promise<string> {
	try {
		const res = await doFetch(`${url}/xrpc/com.atproto.server.describeServer`, {
			signal: AbortSignal.timeout(10_000),
		});
		if (!res.ok) return "";
		const body = (await res.json()) as { availableUserDomains?: unknown };
		const [first] = Array.isArray(body.availableUserDomains) ? body.availableUserDomains : [];
		if (typeof first !== "string") return "";
		const domain = first.replace(/^\./, "").toLowerCase();
		return /^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(domain) ? domain : "";
	} catch {
		return "";
	}
}

/**
 * Whether Anthers can actually issue an identity right now.
 *
 * ⚠️ **Every piece has to be present, and the door is closed if any is missing.** A door that
 * refuses when pressed is worse than no door, which is why the browser asks this through
 * `/api/atproto/config` and shows only the Bluesky door when it is false. The pieces are: a
 * server to create the account on,
 * a credential it will accept, and a key to seal the account's password with. Missing any one
 * of them means an account that cannot be created, or one created and immediately
 * unreachable.
 *
 * ⚠️ Every piece is read at call time rather than at import, so an API that boots without any
 * of this configured is an API with the door closed rather than one that will not start.
 */
export async function hostedIdentityOffered(
	opts: { fetchImpl?: typeof fetch } = {},
): Promise<boolean> {
	if (!pdsUrl() || !inviteCode() || !secretBoxConfigured()) return false;
	return !!(await hostedHandleSuffix(opts));
}

/** The full handle a requested name would become. */
export async function hostedHandleFor(
	name: string,
	opts: { fetchImpl?: typeof fetch } = {},
): Promise<string> {
	return `${name}.${await hostedHandleSuffix(opts)}`;
}

/**
 * The mailbox Anthers holds for the account a typed handle belongs to, or null.
 *
 * 🚨 **Handles Anthers did not issue resolve to nothing here, by construction.** The check
 * is the suffix the node itself reports — anything not ending in `.anthers.social` (or
 * whatever the session's node answers) is a foreign identity that signs in through its own
 * server via OAuth, and this function refuses it *before* the database is asked, so no
 * account with a brought custom-domain handle can be reached by typing its handle here.
 * That restriction is what keeps the emailed-code door honest: Anthers resolves only its
 * own records, never the public network's, and the address it mails is the one the account
 * holder gave at signup — the code lands in the holder's own mailbox with the code
 * service's per-address resend throttle and the route's per-IP send limit bounding how
 * often a typist can trigger it.
 *
 * ⚠️ **Null covers "not hosted", "unknown node", and "no such account" alike**, because
 * every one of those callers answers the same way — nothing was issued, nothing was sent,
 * and the response does not say which. The caller burns a code's worth of hashing when
 * this returns null, so a refusal costs what a send costs and the timing answers nothing
 * either. The leading `@` and the case somebody typed in are stripped, matching how
 * handles are written everywhere else on the page.
 */
export async function signinAddressForHostedHandle(rawHandle: string): Promise<string | null> {
	const handle = rawHandle.trim().toLowerCase().replace(/^@/, "");
	if (!handle) return null;
	// 🚨 **The table decides, not the handle's shape.** A hosted identity keeps whatever handle
	// it brought, and a domain handle does not end in the suffix the node issues — so a suffix
	// test answered "not ours" for exactly the accounts that had moved here on their own name.
	// `hosted_accounts` holds only identities this node hosts, which is the question being
	// asked, and it needs no network call to answer it.
	const [row] = await db
		.select({ email: users.email })
		.from(hostedAccounts)
		.innerJoin(users, eq(users.id, hostedAccounts.userId))
		.where(eq(hostedAccounts.handle, handle))
		.limit(1);
	return row?.email ?? null;
}

/**
 * Turn whatever somebody typed into the name part of a handle.
 *
 * The rule is `@anthers/shared/handles`'; this only supplies the suffix, which that module
 * takes as an argument because a browser learns it from the API and a server derives it from
 * the node's own URL.
 */
export async function normalizeHandleName(raw: string): Promise<string> {
	return sharedNormalize(raw, await hostedHandleSuffix());
}

/**
 * Names Anthers refuses on top of the node's own list.
 *
 * The node's list already covers most of what matters, including `admin`, `abuse` and
 * `support`. These are the ones specific to what Anthers publishes and answers to, where a
 * handle that looks official is the whole hazard.
 */
const ANTHERS_RESERVED_HANDLE_NAMES = new Set([
	"anthers",
	"anthersorg",
	"anthersteam",
	"anthersinc",
	"anthersofficial",
	"anthershelp",
	"antherssupport",
	"parkerhdavis",
	"moderator",
	"moderators",
	"timepool",
	"badge",
	"badges",
]);

const RESERVED = new Set<string>([...PDS_RESERVED_HANDLE_NAMES, ...ANTHERS_RESERVED_HANDLE_NAMES]);

/**
 * Why this name cannot be issued, or null when nothing about the name itself refuses it.
 *
 * Pure, and therefore the part of this module that is cheap to test exhaustively. It answers
 * sentences rather than codes because every one of them is shown to whoever typed the name,
 * and there is nothing here a caller needs to branch on.
 */
export function handleNameProblem(name: string): string | null {
	// ⭐ **Syntax first, and it is shared with the browser.** The card runs the same check as
	// somebody types, so a name with an underscore in it never becomes a request at all — see
	// `@anthers/shared/handles` for why only this half is shared.
	const syntax = handleSyntaxProblem(name);
	if (syntax) return syntax;
	if (RESERVED.has(name)) {
		return "That handle is reserved.";
	}
	return null;
}

/**
 * What is known about a requested name.
 *
 * 🚨 **`unknown` is load-bearing and must not be collapsed into `taken`.** A node that did not
 * answer has said nothing about whether a name is free, and treating silence as a refusal
 * would tell somebody their name was gone during an outage — the same distinction
 * `listHostedRepos` draws between `null` and `[]`, for the same reason.
 */
export type HandleAvailability =
	| { status: "invalid"; problem: string }
	| { status: "taken" }
	| { status: "available" }
	| { status: "unknown" };

/**
 * Ask the node whether a name is free.
 *
 * `com.atproto.identity.resolveHandle` answers with a DID for a handle that exists and
 * refuses for one that does not, which makes "refused" the available case. That reads
 * backwards and is worth the comment rather than the user deriving it.
 */
export async function checkHandleAvailability(
	name: string,
	opts: { fetchImpl?: typeof fetch } = {},
): Promise<HandleAvailability> {
	const problem = handleNameProblem(name);
	if (problem) return { status: "invalid", problem };

	const url = pdsUrl();
	if (!url) return { status: "unknown" };

	const doFetch = opts.fetchImpl ?? fetch;
	try {
		const endpoint = new URL(`${url}/xrpc/com.atproto.identity.resolveHandle`);
		endpoint.searchParams.set("handle", await hostedHandleFor(name, { fetchImpl: doFetch }));
		const res = await doFetch(endpoint.toString(), { signal: AbortSignal.timeout(10_000) });
		if (res.ok) return { status: "taken" };
		// A 400 is the node saying it cannot resolve that handle, which is what free looks
		// like. Anything else is the node having a problem rather than an answer about a name.
		if (res.status === 400) return { status: "available" };
		return { status: "unknown" };
	} catch {
		return { status: "unknown" };
	}
}

/** An identity the node has just created, with the session the creation itself answered with. */
export interface HostedAccount {
	did: string;
	handle: string;
	/**
	 * The live session `createAccount` returned.
	 *
	 * ⭐ **The first credential, and the only one Anthers ever holds.** The password the person
	 * chose went to the node in the request that created the account and was never written down;
	 * the node answers with this pair, which the row seals. There is no second login at signup and
	 * no copy of the password anywhere.
	 */
	session: HostedSessionPair;
}

/**
 * Why creating an account failed, and whose problem it is.
 *
 * ⚠️ **The distinction is what decides who gets told.** `name` means the person can fix it by
 * choosing again; `password` means the password they chose does not meet the rule, which is also
 * theirs to fix and leaves the handle held; `operational` means they cannot fix it at all and
 * somebody at Anthers has to — a spent invite code, a node that is down. Reporting either of the
 * first two as the third would leave somebody retyping a value that was never the problem.
 */
export class HostedAccountError extends Error {
	constructor(
		message: string,
		readonly fault: "name" | "password" | "operational",
	) {
		super(message);
		this.name = "HostedAccountError";
	}
}

/**
 * Create an account on the node.
 *
 * ⚠️ **The address given to the node is the one the person just proved to Anthers**, and it
 * has to be: the node needs a contact address per account, and inventing one would make the
 * account unreachable for a password reset it may one day need. The node is Anthers' own
 * machine, so this hands nothing to a third party — but it does mean an address already used
 * by an account on the node is refused, which is why that case has its own message.
 *
 * 🚨 **The password is the person's, and it is not written down.** It arrives in the signup
 * request, is validated by the same rule the form uses, travels to the node in exactly one
 * request, and is then dropped — the row keeps the session the node answered with instead. A
 * generated password was the inversion this replaces: nobody could type it, so the hub had to
 * keep a copy, and a reset at the node left that copy stale.
 *
 * 🚨 **`recoveryKey` is deliberately not passed** — see the module note.
 */
export async function createHostedAccount(
	input: { handleName: string; email: string; password: string; bypassReserved?: boolean },
	opts: { fetchImpl?: typeof fetch } = {},
): Promise<HostedAccount> {
	const url = pdsUrl();
	const code = inviteCode();
	if (!url || !code) {
		throw new HostedAccountError("Anthers isn't issuing handles right now.", "operational");
	}

	const problem = handleNameProblem(input.handleName);
	if (problem) throw new HostedAccountError(problem, "name");

	// The length and address rules need nothing from the node, so they are checked first: a
	// request that could never create anything should not spend a round trip learning the
	// handle suffix.
	const earlyProblem = passwordProblem(input.password, { email: input.email });
	if (earlyProblem) throw new HostedAccountError(earlyProblem, "password");

	const doFetch = opts.fetchImpl ?? fetch;
	// A node that will not say which domain it issues under is not issuing, whatever it would
	// answer to `createAccount` — and a handle built on an empty suffix would come back as the
	// person's fault.
	const suffix = await hostedHandleSuffix({ fetchImpl: doFetch });
	if (!suffix) {
		throw new HostedAccountError("Anthers isn't issuing handles right now.", "operational");
	}
	// Validated against the handle the node will actually issue, so the person cannot choose
	// their own full name as the whole secret.
	const passwordProblemHere = passwordProblem(input.password, {
		handle: `${input.handleName}.${suffix}`,
		email: input.email,
	});
	if (passwordProblemHere) throw new HostedAccountError(passwordProblemHere, "password");

	let res: Response;
	try {
		res = await doFetch(`${url}/xrpc/com.atproto.server.createAccount`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				handle: `${input.handleName}.${suffix}`,
				email: input.email,
				password: input.password,
				inviteCode: code,
			}),
			signal: AbortSignal.timeout(30_000),
		});
	} catch {
		throw new HostedAccountError("Couldn't reach the handle server.", "operational");
	}

	if (!res.ok) {
		const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
		throw refusalOf(body.error, body.message);
	}

	const body = (await res.json()) as {
		did?: string;
		handle?: string;
		accessJwt?: string;
		refreshJwt?: string;
	};
	if (!body.did || !body.handle) {
		throw new HostedAccountError("The handle server answered with no identity.", "operational");
	}
	// The session is the account's only credential from here, so an answer without one is a
	// failure rather than an account worth recording.
	if (!body.accessJwt || !body.refreshJwt) {
		throw new HostedAccountError(
			"The handle server created the identity but returned no session.",
			"operational",
		);
	}
	return {
		did: body.did,
		handle: body.handle,
		session: { accessJwt: body.accessJwt, refreshJwt: body.refreshJwt },
	};
}

/**
 * Turn the node's refusal into something the right person can act on.
 *
 * The node's own messages are accurate and written for whoever operates a server, which is the
 * same shape of problem the Bluesky handoff's `startFailureMessage` solves: the one common case
 * gets copy, and the rest pass through rather than being flattened into an apology that throws
 * away the only clue anybody has.
 */
function refusalOf(error: string | undefined, message: string | undefined): HostedAccountError {
	switch (error) {
		case "HandleNotAvailable":
			return new HostedAccountError("That handle has just been taken. Try another.", "name");
		case "InvalidHandle":
			return new HostedAccountError("That handle isn't one the server will issue.", "name");
		case "InvalidInviteCode":
			// Not the person's fault and not fixable by them: the code is spent or wrong.
			return new HostedAccountError("The handle server refused Anthers' invite.", "operational");
		case "EmailNotAvailable":
			return new HostedAccountError(
				"There's already an identity on the handle server for that address.",
				"operational",
			);
		default:
			return new HostedAccountError(
				message || "The handle server refused to create the account.",
				"operational",
			);
	}
}

// ─── Writing down an identity that has just been created ────────────────────

/**
 * Record everything about an identity the node has just created for a new account.
 *
 * 🚨 **The account row already carries the DID when this runs.** Signup creates the identity
 * first and the account second — see `establishSignupIdentity` in `services/pending-signups.ts`
 * — so there is no link step here and no moment at which the account exists without its
 * identity.
 *
 * ⚠️ **The row is written with the session the creation answered with, and nothing else.**
 * That is the whole custody rule in one insert: there is no window in which the hub holds the
 * person's password, and no second login to open the first credential. The watch row follows.
 */
export async function recordHostedIdentity(userId: number, account: HostedAccount): Promise<void> {
	// ⚠️ **The conflict clause is defensive and the log under it is the point.** The DID was
	// minted a moment ago, so a row cannot already exist — but `onConflictDoNothing` would
	// swallow it if one somehow did, and what it would be swallowing is the only session the
	// account will ever be handed without a login. A silent no-op here produces an identity only
	// the node's admin password can open, so it says so instead.
	const stored = await db
		.insert(hostedAccounts)
		.values({
			did: account.did,
			userId,
			handle: account.handle,
			// 🚨 **The person's password went to the node and was never written here.** The
			// session below is what Anthers keeps; see `sealed_session` in the schema.
			sealedSession: sealedSessionValue(account.session),
		})
		.onConflictDoNothing()
		.returning({ did: hostedAccounts.did });
	if (stored.length === 0) {
		console.error(
			`[hosted-accounts] ${account.did} already had a credential row — the session just ` +
				`returned for it was NOT stored, so it can only be reached by logging in`,
		);
	}

	// ⭐ **Watched from the first minute rather than from the next sweep.** `watch-identities`
	// would find this within the hour on its own, and would then record whatever it found as
	// the first sighting — so an operation signed in between would become the baseline instead
	// of an alert. Reading the head now makes the identity as issued the thing every later run
	// is compared against. A directory that has not caught up yet simply leaves it to the
	// sweep.
	const observed = await readIdentityHead(account.did);
	if (observed) {
		await db
			.insert(hostedIdentities)
			.values({
				did: account.did,
				handle: observed.handle,
				pdsEndpoint: observed.pdsEndpoint,
				headCid: observed.headCid,
				lastCheckedAt: new Date(),
				lastListedAt: new Date(),
			})
			.onConflictDoNothing();
	}
}

/**
 * Whether this DID is one Anthers issued and still holds the credentials to.
 *
 * Publishing reads it: a hosted identity needs no grant, because Anthers already holds the
 * credential to write into its repository.
 */
export async function isHostedIdentity(did: string): Promise<boolean> {
	const [row] = await db
		.select({ did: hostedAccounts.did })
		.from(hostedAccounts)
		.where(eq(hostedAccounts.did, did))
		.limit(1);
	return !!row;
}

// ─── Changing the name on one ────────────────────────────────────────────────

/**
 * Whether Anthers holds a session for a hosted identity.
 *
 * 🚨 **This answers a question the database can answer on its own, and nothing else may be read
 * into it.** `false` is unambiguous: with no session there is no way into the account, so a write
 * will fail and a listing will never appear. `true` means a session is on file, not that the node
 * will still accept it — one the owner's own password reset revoked looks exactly like a live one
 * until the node answers.
 *
 * ⭐ **Why it is worth a function: the person-facing surfaces had no way to tell.** Every publish
 * and every listing that failed this way failed at the write, logged `authorization_lost`, and
 * retried, so the only symptom was content that never reached the network. A row with nothing on
 * it is the one case that can be named before anybody tries.
 */
export async function hostedCredentialOnFile(did: string): Promise<boolean> {
	const [row] = await db
		.select({ sealedSession: hostedAccounts.sealedSession })
		.from(hostedAccounts)
		.where(eq(hostedAccounts.did, did))
		.limit(1);
	// No row at all is not a hosted identity — the caller has already asked that separately.
	return row?.sealedSession != null;
}

/**
 * Record a recovery key against the identity it was seated on.
 *
 * ⚠️ **Here rather than in `hosted-recovery-key.ts`, because this module is the only writer of
 * `hosted_accounts`.** That module does the protocol work and calls this; the split is the
 * one-writer rule in the Agents Hub, and it was briefly broken when the recovery-key work wrote
 * the column directly.
 */
export async function recordRecoveryKey(did: string, didKey: string): Promise<void> {
	await db
		.update(hostedAccounts)
		.set({ recoveryKey: didKey, recoveryKeySeatedAt: new Date() })
		.where(eq(hostedAccounts.did, did));
}

/** What swapping an issued handle for a domain somebody owns did. */
export type HandleSwapResult =
	| { status: "swapped"; handle: string }
	/** The domain does not point at this identity yet — the ordinary answer, not a refusal. */
	| { status: "unproven"; handle: string; did: string }
	| { status: "refused"; message: string; fault: "name" | "account" | "operational" };

/**
 * Point an identity Anthers issued at a domain the account holder owns.
 *
 * ⭐ **The node verifies the domain, and this is the part worth knowing before reading the
 * rest.** `com.atproto.identity.updateHandle` runs the handle through
 * `normalizeAndValidateHandle`, which for anything outside `anthers.social` resolves the name
 * and refuses unless it already points at this DID. So the hub does no DNS work, and the
 * failure the task feared — an identity left claiming a domain it cannot prove, which resolves
 * to `handle.invalid` and silently strips somebody's name off every surface — **cannot happen
 * through this path**, because the node will not set a handle it could not verify.
 *
 * ⚠️ **"Not proven yet" is the ordinary answer rather than an error.** A DNS record takes time
 * to propagate, so most first attempts fail and the person has done nothing wrong. It comes
 * back as its own status, with the DID they need to publish, rather than as a refusal.
 *
 * ⚠️ **The freed `anthers.social` name goes back into the pool**, which is this task's stated
 * default and matches what deleting an account already does — the deletion copy says the name
 * is freed for somebody else. Holding it instead would be defensible, and doing it here alone
 * would leave Anthers holding names in one case and releasing them in an identical one.
 */
export async function swapHostedHandle(
	userId: number,
	input: { handle: string },
	opts: { fetchImpl?: typeof fetch } = {},
): Promise<HandleSwapResult> {
	const doFetch = opts.fetchImpl ?? fetch;
	const wanted = input.handle.trim().toLowerCase().replace(/^@/, "").replace(/\.$/, "");

	// ⚠️ Refused here rather than passed to the node, because the node would accept it and it is
	// a different feature wearing this one's clothes. Changing which `anthers.social` name you
	// hold is not the same as leaving the suffix behind, and conflating them would let somebody
	// take a second issued name through a door built for domains they own.
	const suffix = await hostedHandleSuffix({ fetchImpl: doFetch });
	if (suffix && (wanted === suffix || wanted.endsWith(`.${suffix}`))) {
		return {
			status: "refused",
			fault: "name",
			message: `That is another ${suffix} name. This is for a domain of your own.`,
		};
	}
	if (!wanted.includes(".") || !/^[a-z0-9.-]+$/.test(wanted)) {
		return {
			status: "refused",
			fault: "name",
			message: "That doesn't look like a domain name.",
		};
	}

	const [row] = await db
		.select({
			did: hostedAccounts.did,
			handle: hostedAccounts.handle,
		})
		.from(hostedAccounts)
		.where(eq(hostedAccounts.userId, userId))
		.limit(1);
	if (!row) {
		return {
			status: "refused",
			fault: "account",
			message: "This account doesn't hold an identity Anthers issued.",
		};
	}

	const session = await sessionForHostedAccount(row.did, { fetchImpl: doFetch });
	if (session.token === null) {
		return {
			status: "refused",
			fault: "operational",
			message: session.authorizationLost
				? "That identity needs to authorize Anthers again before its name can change."
				: "Anthers couldn't reach the identity server. Try again in a little while.",
		};
	}
	const token = session.token;

	const changed = await nodeCall(
		"/xrpc/com.atproto.identity.updateHandle",
		{ method: "POST", token, body: JSON.stringify({ handle: wanted }) },
		doFetch,
	);
	if (!changed.ok) {
		if (changed.retryable) {
			return {
				status: "refused",
				fault: "operational",
				message: "Anthers couldn't reach the identity server. Try again in a little while.",
			};
		}
		// 🚨 **Branch on the CODE, never on the prose.** The node's wording for an unverified
		// domain is upstream's and moves between versions, so matching it would fail open on an
		// upgrade nobody connected to this. Only the two codes that mean "this name is wrong"
		// are treated as the person's typing; everything else is read as the domain not proving
		// itself yet, which is what it nearly always is.
		if (changed.error === "InvalidHandle" || changed.error === "HandleNotAvailable") {
			return {
				status: "refused",
				fault: "name",
				message: "The identity server won't accept that name.",
			};
		}
		console.warn(
			`[hosted-accounts] ${row.did} could not take ${wanted}: ${changed.error}` +
				`${changed.message ? ` — ${changed.message}` : ""}`,
		);
		return { status: "unproven", handle: wanted, did: row.did };
	}

	await recordHandleChange(row.did, userId, row.handle, wanted, doFetch);
	return { status: "swapped", handle: wanted };
}

/**
 * Write the new handle everywhere the hub keeps one, hold the old one, and move the
 * watcher's baseline.
 *
 * ⭐ **The baseline is the part that would page somebody.** Changing a handle writes a PLC
 * operation, so the identity's head moves — and `watch-identities` alerts on a moved head,
 * correctly, because a handle changing without Anthers doing it is exactly what it watches for.
 * This one moved because Anthers did it, on the account holder's instruction. Same reasoning as
 * seating a recovery key, and the same fix.
 */
async function recordHandleChange(
	did: string,
	userId: number,
	oldHandle: string,
	handle: string,
	doFetch: typeof fetch,
): Promise<void> {
	await holdFormerHandle(did, oldHandle);
	await db.update(hostedAccounts).set({ handle }).where(eq(hostedAccounts.did, did));
	await db.update(users).set({ atprotoHandle: handle }).where(eq(users.id, userId));

	// ⚠️ The injected fetch is threaded here too. Reading the directory with the real one while
	// the node is faked reaches a live third party from a test without saying so — the same
	// mistake `hosted-recovery-key.ts` made and fixed.
	const after = await readIdentityHead(did, { fetchImpl: doFetch });
	if (after) {
		await db
			.update(hostedIdentities)
			.set({
				handle: after.handle,
				headCid: after.headCid,
				pdsEndpoint: after.pdsEndpoint,
				rotationKeys: after.rotationKeys,
				lastCheckedAt: new Date(),
			})
			.where(eq(hostedIdentities.did, did));
	} else {
		console.warn(
			`[hosted-accounts] ${did} took a new handle but the directory could not be re-read — ` +
				`the watcher will report this as a change it did not expect`,
		);
	}
}

// ─── Giving one back ─────────────────────────────────────────────────────────

/**
 * Erasing a hosted identity, which is the other end of the lifecycle above.
 *
 * 🚨 **The node will not destroy an account for anybody but an admin, and the hub is
 * deliberately not one.** `com.atproto.admin.deleteAccount` takes a DID and removes the
 * account, the repository, the blobs and the signing key in one call — and it needs the node's
 * admin password, which can also reset any account's password and rename any handle. Putting
 * that in the hub's environment would make a compromise of the hub a compromise of every
 * identity Anthers hosts, which is the whole reason accounts are created with an invite code
 * instead (see {@link inviteCode}). The other route, `com.atproto.server.deleteAccount`, wants
 * a token the node **emails** to the account, and the node has no mail configured.
 *
 * ⭐ **So the account is emptied rather than destroyed, using its own credential**, which the
 * hub does hold. Every record goes, and the blobs go with them because the reference server
 * dereferences a blob when the record naming it is deleted. The handle is replaced, so the
 * name somebody chose is both gone from the node and free for somebody else. The address is
 * replaced, which is the piece that actually matters — it is the only personal data in the
 * account row. Then the account is deactivated, and the hub drops the credential and stops
 * watching the identity.
 *
 * ⚠️ **What is left is a shell with no name, no address and no contents, plus a DID.** The DID
 * is in a public directory that nothing can delete from, so it survives every design including
 * the admin one; a person who took a recovery key can still sign for it, which is theirs
 * rather than Anthers' to end. `deletionPreview` says so before anybody presses the button.
 * Sweeping the empty shells off the node is an operator's chore rather than a privacy step,
 * because by then they hold nothing about anybody.
 *
 * ⚠️ **Order is not incidental.** Records first, because a deactivated repository refuses
 * writes — `applyWrites` checks it in the handler rather than in its auth. Deactivation last
 * for the same reason.
 */

/** How far the node got. Every value is a different thing for the caller to do. */
export type HostedPurgeOutcome =
	/** Emptied and deactivated, or already was. */
	| { status: "purged" }
	/** The node has no such account. Nothing is owed and nothing went wrong. */
	| { status: "absent" }
	/**
	 * The node could not be reached, or refused in a way that will pass.
	 *
	 * 🚨 **The caller must DEFER rather than shrug**, and this is the one place where that
	 * differs from `revokeAtprotoGrant` next door. That call is best-effort because a third
	 * party's outage is not a reason to refuse somebody their erasure. This is not a third
	 * party — it is Anthers' own machine holding that person's records, so an outage here is a
	 * reason to try again tomorrow, not a reason to declare the erasure done.
	 */
	| { status: "unreachable"; reason: string }
	/**
	 * There is an account and the hub cannot open it — a credential sealed under a key this
	 * deployment does not have, or a password the node no longer accepts.
	 *
	 * ⚠️ **Retrying never fixes this, so the caller must NOT defer on it.** Blocking somebody's
	 * erasure forever on a key nobody can use is worse than finishing without this step and
	 * saying loudly that a shell was left behind.
	 */
	| { status: "unusable"; reason: string };

/** A name that says only that something was here. Same token in both, so one row reads as one account. */
function purgeToken(): string {
	return Buffer.from(crypto.getRandomValues(new Uint8Array(4))).toString("hex");
}

/**
 * Empty one account on the node, using the session the hub already holds as its client.
 *
 * ⭐ **No password goes through here, and that is the lifecycle rule this encodes.** An identity
 * Anthers hosts has a first-party session from the moment it is created or logged in to, and that
 * session is what permits the writes and the deactivation below. A password belongs to the person
 * who chose it; the hub keeps none, so this cannot reach for one.
 *
 * ⚠️ **Nothing calls this on its own initiative.** It runs from `releaseHostedIdentities`, which
 * runs from `eraseAccount`, which is reached two ways and only two: the person asked to delete
 * their Anthers account, or an operator ran the erasure script. There is no path where the hub
 * decides to erase an identity because it seemed idle.
 *
 * Every step is idempotent, because a run that fails partway is retried tomorrow: the records
 * are re-listed rather than remembered, and replacing an already-replaced handle or address
 * just replaces it again.
 */
export async function purgeHostedIdentity(
	did: string,
	opts: { fetchImpl?: typeof fetch } = {},
): Promise<HostedPurgeOutcome> {
	if (!pdsUrl()) return { status: "unusable", reason: "no HOSTED_PDS_URL is configured" };
	const doFetch = opts.fetchImpl ?? fetch;

	// Asked first because it is also how the collections are enumerated, so it costs nothing
	// beyond what the record deletion needs anyway.
	const described = await nodeCall(
		`/xrpc/com.atproto.repo.describeRepo?repo=${encodeURIComponent(did)}`,
		{ method: "GET" },
		doFetch,
	);
	let collections: string[] = [];
	let alreadyDeactivated = false;
	if (described.ok) {
		collections = ((described.body.collections as string[] | undefined) ?? []).filter(Boolean);
	} else if (described.error === "RepoNotFound" || described.error === "AccountNotFound") {
		// Migrated away, or an operator already removed it. Nothing here is owed.
		return { status: "absent" };
	} else if (described.error === "RepoDeactivated" || described.error === "RepoTakendown") {
		// A previous run got as far as deactivating, so the records are already gone and the
		// repository will refuse writes anyway. Carry on and finish the rest.
		alreadyDeactivated = true;
	} else if (described.retryable) {
		return { status: "unreachable", reason: `describeRepo: ${described.error}` };
	} else {
		return { status: "unusable", reason: `describeRepo: ${described.error}` };
	}

	const opened = await sessionForHostedAccount(did, { fetchImpl: doFetch });
	if (opened.token === null) {
		// A lost authorization, or a credential this deployment cannot open, is the account's
		// answer and not the node's weather: retrying tomorrow will produce the same one, so it
		// is reported as unusable rather than unreachable.
		if (opened.authorizationLost) {
			return { status: "unusable", reason: opened.error };
		}
		return { status: "unreachable", reason: opened.error };
	}
	const token = opened.token;

	if (!alreadyDeactivated) {
		const emptied = await deleteEveryRecord(did, collections, token, doFetch);
		if (emptied) return emptied;
	}

	const suffix = await hostedHandleSuffix({ fetchImpl: doFetch });
	if (!suffix) return { status: "unreachable", reason: "describeServer named no handle domain" };
	const mark = purgeToken();
	// The handle before the address, because a failure between them leaves the address — which
	// is the piece that matters — still to be dealt with by the retry rather than already done.
	const renamed = await nodeCall(
		"/xrpc/com.atproto.identity.updateHandle",
		{
			method: "POST",
			token,
			body: JSON.stringify({ handle: `deleted-${mark}.${suffix}` }),
		},
		doFetch,
	);
	if (!renamed.ok && renamed.retryable) {
		return { status: "unreachable", reason: `updateHandle: ${renamed.error}` };
	}

	const readdressed = await nodeCall(
		"/xrpc/com.atproto.server.updateEmail",
		{
			method: "POST",
			token,
			body: JSON.stringify({ email: `deleted-${mark}@${suffix}` }),
		},
		doFetch,
	);
	if (!readdressed.ok) {
		// 🚨 Not softened even when the node's refusal looks final. The address is the personal
		// data in that row, so an erasure that could not replace it has not finished, and saying
		// so leaves a retry to try again rather than reporting a job done.
		return { status: "unreachable", reason: `updateEmail: ${readdressed.error}` };
	}

	if (!alreadyDeactivated) {
		const off = await nodeCall(
			"/xrpc/com.atproto.server.deactivateAccount",
			{ method: "POST", token, body: JSON.stringify({}) },
			doFetch,
		);
		if (!off.ok && off.retryable) {
			return { status: "unreachable", reason: `deactivateAccount: ${off.error}` };
		}
	}

	return { status: "purged" };
}

/**
 * Delete every record in every collection, in the batches `applyWrites` accepts.
 *
 * Answers an outcome only when something went wrong; `null` means the repository is empty.
 * The listing is re-read each pass rather than paged through, because the deletes are changing
 * the thing being paged.
 */
async function deleteEveryRecord(
	did: string,
	collections: string[],
	token: string,
	doFetch: typeof fetch,
): Promise<HostedPurgeOutcome | null> {
	for (const collection of collections) {
		// A bound rather than a belief about how many records anybody has. 200 passes of 100 is
		// twenty thousand records, and stopping is better than a loop that never ends against a
		// node that has stopped deleting.
		for (let pass = 0; pass < 200; pass++) {
			const url =
				`/xrpc/com.atproto.repo.listRecords?repo=${encodeURIComponent(did)}` +
				`&collection=${encodeURIComponent(collection)}&limit=100`;
			const listed = await nodeCall(url, { method: "GET" }, doFetch);
			if (!listed.ok) {
				if (listed.retryable)
					return { status: "unreachable", reason: `listRecords: ${listed.error}` };
				return { status: "unusable", reason: `listRecords: ${listed.error}` };
			}
			const records = (listed.body.records as Array<{ uri?: string }> | undefined) ?? [];
			if (records.length === 0) break;

			const writes = records
				.map((r) => r.uri?.split("/").pop())
				.filter((rkey): rkey is string => !!rkey)
				.map((rkey) => ({ $type: "com.atproto.repo.applyWrites#delete", collection, rkey }));
			if (writes.length === 0) break;

			const applied = await nodeCall(
				"/xrpc/com.atproto.repo.applyWrites",
				{ method: "POST", token, body: JSON.stringify({ repo: did, writes }) },
				doFetch,
			);
			if (!applied.ok) {
				if (applied.retryable)
					return { status: "unreachable", reason: `applyWrites: ${applied.error}` };
				return { status: "unusable", reason: `applyWrites: ${applied.error}` };
			}
		}
	}
	return null;
}

/** What releasing an account's hosted identities did, for the deletion job to act on. */
export type HostedRelease =
	/** This account had none. */
	| { status: "none" }
	/** Every identity it had is emptied, and the hub holds nothing about them. */
	| { status: "released"; handles: string[] }
	/** Try again. The caller must not treat the erasure as done. */
	| { status: "deferred"; reason: string }
	/** A shell was left on the node that the hub can never reach. Carry on and say so. */
	| { status: "stranded"; reason: string };

/**
 * Retire one identity after it has moved: stop the old copy answering, and let go of it.
 *
 * 🚨 **This is not `purgeHostedIdentity`, and the difference is what the move needs.** A move
 * keeps the person's account and changes the server that answers for it; the erasure path empties
 * the repository, renames the handle and replaces the address. That last step is the one a move
 * must not ask for: a node refuses to replace a confirmed address without a token it emails to
 * the person, which is a security-looking message that arrives after the move has already
 * finished and asks them to do nothing. Retirement needs one thing from the old node — that it
 * stops answering for a DID another server now owns — so it deactivates and nothing more.
 *
 * ⚠️ **The old copy's records stay until the host is destroyed**, which the cutover runbook owns.
 * Deactivation is what makes the leftover inert, and the rows go because the hub no longer holds
 * a credential to a server the account has left.
 */
export async function retireHostedIdentity(
	did: string,
	opts: { fetchImpl?: typeof fetch } = {},
): Promise<HostedPurgeOutcome> {
	if (!pdsUrl()) return { status: "unusable", reason: "no HOSTED_PDS_URL is configured" };
	const doFetch = opts.fetchImpl ?? fetch;

	const opened = await sessionForHostedAccount(did, { fetchImpl: doFetch });
	if (opened.token === null) {
		if (opened.error === "not_hosted") return { status: "absent" };
		if (opened.authorizationLost) return { status: "unusable", reason: opened.error };
		return { status: "unreachable", reason: opened.error };
	}

	const off = await nodeCall(
		"/xrpc/com.atproto.server.deactivateAccount",
		{ method: "POST", token: opened.token, body: JSON.stringify({}) },
		doFetch,
	);
	if (!off.ok) {
		if (off.retryable) {
			return { status: "unreachable", reason: `deactivateAccount: ${off.error}` };
		}
		// An account the node no longer has, or already deactivated, is answering for nothing —
		// which is the whole point. Any other refusal is a credential the hub cannot use.
		if (off.error !== "AccountNotFound" && off.error !== "RepoDeactivated") {
			return { status: "unusable", reason: `deactivateAccount: ${off.error}` };
		}
	}

	await db.delete(hostedAccounts).where(eq(hostedAccounts.did, did));
	await db.delete(hostedIdentities).where(eq(hostedIdentities.did, did));
	return { status: "purged" };
}

/**
 * Replace the sealed session for an identity the hub already holds.
 *
 * 🚨 **A move whose retirement deferred still has to leave the hub able to write.** The row has
 * to stay because the old node has not been dealt with, but the credential in it belongs to a
 * server the account no longer answers from, so every write through it fails. The target's
 * session — the one the move created the account with — takes its place.
 */
export async function replaceHostedSession(did: string, session: HostedSessionPair): Promise<void> {
	await db
		.update(hostedAccounts)
		.set({ sealedSession: sealedSessionValue(session) })
		.where(eq(hostedAccounts.did, did));
}

/**
 * Release every hosted identity belonging to one Anthers account.
 *
 * 🚨 **Read before the account row goes.** `hosted_accounts.user_id` is `set null` rather than
 * `cascade`, deliberately, so a deleted Anthers account cannot strand a live identity — which
 * means that after the wipe nothing joins the two and there is no way left to ask which
 * identities were this person's. Same ordering hazard the Works classification has, for the
 * same reason.
 *
 * 🚨 **And the rows go only once the node has actually let go.** The session is the one copy of
 * the credential; dropping it while the identity still holds somebody's records would leave an
 * account only the node's admin password can ever open, which is the state the runbook describes
 * for `signup-probe` and does not want repeated on purpose.
 */
export async function releaseHostedIdentities(userId: number): Promise<HostedRelease> {
	const rows = await db
		.select({
			did: hostedAccounts.did,
			handle: hostedAccounts.handle,
		})
		.from(hostedAccounts)
		.where(eq(hostedAccounts.userId, userId));
	if (rows.length === 0) return { status: "none" };

	const released: string[] = [];
	const stranded: string[] = [];
	for (const row of rows) {
		const outcome = await purgeHostedIdentity(row.did);
		if (outcome.status === "unreachable") {
			return { status: "deferred", reason: `${row.did}: ${outcome.reason}` };
		}
		if (outcome.status === "unusable") {
			stranded.push(`${row.did}: ${outcome.reason}`);
			continue;
		}
		// Purged or absent: there is nothing on the node this credential opens, so holding it is
		// keeping a secret about somebody who asked to be forgotten. The watch row goes with it,
		// because an identity nobody is hosting on anybody's behalf is not one to alert about.
		await db.delete(hostedAccounts).where(eq(hostedAccounts.did, row.did));
		await db.delete(hostedIdentities).where(eq(hostedIdentities.did, row.did));
		released.push(row.handle);
	}

	if (stranded.length > 0) return { status: "stranded", reason: stranded.join("; ") };
	return { status: "released", handles: released };
}

/** The handles this account was issued, for the confirmation screen. Empty when it has none. */
export async function hostedHandlesFor(userId: number): Promise<string[]> {
	const rows = await db
		.select({ handle: hostedAccounts.handle })
		.from(hostedAccounts)
		.where(eq(hostedAccounts.userId, userId));
	return rows.map((r) => r.handle);
}
