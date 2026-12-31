// SPDX-License-Identifier: Apache-2.0
/**
 * Asking a creator for permission to publish their listings, and remembering the answer.
 *
 * 🚨 **Two refusals carry the weight, and both protect somebody other than the person pressing
 * the button.** The flow must authorize against the DID already on the account rather than a
 * handle the browser supplied, and the callback must refuse an identity that is not the one
 * linked. Either one missing puts a creator's catalog in a stranger's repository.
 *
 * ⭐ **The pair about what a sign-in asks for is the subtler half, and an earlier version of
 * this file asserted the wrong one of them.** One OAuth session is stored per DID, so each
 * authorization replaces the last — which means a sign-in that asked for identity alone would
 * discard a publishing permission the creator had already granted, and the first sign of it
 * would be a listing that stopped updating. So a creator's sign-in carries their permission
 * through, *and* a user's still asks for nothing beyond identity. Asking everybody would
 * make the first test pass and is why the second one is here.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { db } from "@anthers/db";
import {
	atprotoSessions,
	desktopAuthRequests,
	handleHistory,
	hostedAccounts,
	users,
	works,
} from "@anthers/db/schema";
import { OAuthCallbackError } from "@atproto/oauth-client";
import { eq, like } from "drizzle-orm";
import app from "../index.js";
import { publishingStateFor } from "../services/atproto.js";
import {
	buildClientMetadata,
	CREATOR_COLLECTIONS,
	CREATOR_SCOPE_EXPANDED,
	CREATOR_SCOPES,
	CREDIT_CONFIRMATION_COLLECTIONS,
	grantedScopeFor,
	setAtprotoClient,
	USER_COLLECTIONS,
	USER_SCOPE_EXPANDED,
	USER_SCOPES,
} from "../services/atproto-client.js";
import { POST_COLLECTION } from "../services/atproto-record-plan.js";
import { WORK_COLLECTION } from "../services/atproto-repo.js";
import {
	createSession,
	pkceChallenge,
	redeemDesktopAuth,
	startDesktopAuth,
	validateSession,
} from "../services/auth.js";
import { oauthWriterFor } from "../services/oauth-repo-writer.js";
import { stopPublishingFor } from "../services/work-listing.js";
import { createAccount } from "./account-fixture";
import { purgeAccountsCreatedHere } from "./cleanup";
import { insertWork } from "./work-fixtures";

purgeAccountsCreatedHere();

const RUN = `pb${Date.now().toString(36)}`;
/**
 * The DID of the account made under `tag`, which the session's server issued. A tag no account was
 * made for — the stranger authorizing as somebody else — gets an identity nobody holds.
 */
const dids = new Map<string, string>();
const did = (tag: string) => dids.get(tag) ?? `did:plc:${RUN}${tag}`;

/** The full grant, spelled the way an authorization server answers it — see `atproto-scope`. */
const GRANTED = `atproto ${USER_SCOPE_EXPANDED} ${CREATOR_SCOPE_EXPANDED}`;

/** What a grant under the retired catalog set expanded to: Work listings, and nothing else. */
const WORK_ONLY = "atproto repo:org.anthers.work";

const CREATOR_SCOPE = CREATOR_SCOPES[0];

let lastAuthorize: { input: string; options: { state?: string; scope?: string } } | undefined;
let nextCallback: { did: string; state?: string; scope?: string } | undefined;
/** An authorization server's refusal, thrown by the callback in place of a session. */
let nextCallbackError: Error | undefined;
const revoked: string[] = [];

const realFetch = globalThis.fetch;

beforeAll(() => {
	// The same one-object fake `atproto-login.test.ts` uses, plus the two things this flow
	// touches that a sign-in does not: a session that will say what it was granted, and a
	// `revoke` for handing the permission back.
	setAtprotoClient({
		authorize: async (input: string, options: { state?: string; scope?: string }) => {
			lastAuthorize = { input, options };
			return new URL("https://bsky.social/oauth/authorize?fake=1");
		},
		callback: async () => {
			if (nextCallbackError) {
				const staged = nextCallbackError;
				nextCallbackError = undefined;
				throw staged;
			}
			if (!nextCallback) throw new Error("no callback staged");
			const staged = nextCallback;
			return {
				session: {
					did: staged.did,
					getTokenInfo: async () => ({ scope: staged.scope ?? "atproto" }),
				},
				state: staged.state,
			};
		},
		revoke: async (sub: string) => void revoked.push(sub),
		identityResolver: {
			resolve: async (didOrHandle: string) => ({
				did: didOrHandle,
				handle: `${RUN}.bsky.social`,
				didDoc: {
					service: [
						{
							id: "#atproto_pds",
							type: "AtprotoPersonalDataServer",
							serviceEndpoint: "https://pds.example",
						},
					],
				},
			}),
		},
	} as never);

	globalThis.fetch = Object.assign(
		async () => new Response("{}", { headers: { "Content-Type": "application/json" } }),
		{ preconnect: realFetch.preconnect },
	);
	process.env.ATPROTO_PUBLISH_ENABLED = "true";
});

afterAll(async () => {
	setAtprotoClient(undefined);
	globalThis.fetch = realFetch;
	delete process.env.ATPROTO_PUBLISH_ENABLED;
	await db.delete(atprotoSessions).where(like(atprotoSessions.did, `did:plc:${RUN}%`));
	// The callback reconcile records the account's previous handle against its DID; the
	// address carries this suite's run tag and the row has no foreign key to the account.
	await db.delete(handleHistory).where(like(handleHistory.oldHandle, `${RUN}%`));
	// A pending enrollment whose callback never ran is not cascaded by the user row: it has no
	// `userId` until it is authorized. The label is the unique handle for this suite's rows.
	await db.delete(desktopAuthRequests).where(like(desktopAuthRequests.label, `${RUN}%`));
	await db.delete(users).where(like(users.email, `${RUN}%`));
});

/**
 * An account holding an identity on the session's server. Brought unless a case asks otherwise,
 * because nearly every case here is about a grant over an identity Anthers holds no credential for.
 */
async function makeUser(
	tag: string,
	opts: { identity?: "hosted" | "brought"; creatorMode?: boolean } = {},
) {
	const { user } = await createAccount(`${RUN}${tag}`, {
		email: `${RUN}${tag}@example.test`,
		emailVerified: true,
		identity: opts.identity ?? "brought",
		fields: { creatorMode: opts.creatorMode ?? true },
	});
	dids.set(tag, user.atprotoDid);
	return user;
}

/** A signed-in POST to the auth initiation, which CSRF requires a real Origin for. */
async function startAuth(body: unknown, token?: string) {
	return app.request("/api/atproto/auth", {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Origin: "http://localhost:3000",
			...(token ? { Cookie: `session=${token}` } : {}),
		},
		body: JSON.stringify(body),
	});
}

async function runCallback(staged: { did: string; state?: string; scope?: string }): Promise<URL> {
	const nonce = crypto.randomUUID();
	const state = JSON.stringify({
		...(staged.state ? JSON.parse(staged.state) : { intent: "publish" }),
		nonce,
	});
	nextCallback = { ...staged, state };
	const res = await app.request(
		`/api/atproto/callback?code=x&state=${encodeURIComponent(state)}&iss=https://bsky.social`,
		{ headers: { Cookie: `atproto_oauth_state=${nonce}` } },
	);
	expect(res.status).toBe(302);
	return new URL(res.headers.get("location") as string);
}

/** A row the SDK would have written before our code records anything against it. */
async function seedSession(d: string, userId?: number) {
	await db.insert(atprotoSessions).values({ did: d, userId, session: {} }).onConflictDoNothing();
}

describe("what the client is allowed to ask for", () => {
	it("declares both permission sets, and still no write-everything scope", () => {
		const prev = process.env.BASE_URL;
		process.env.BASE_URL = "https://anthers.org";
		try {
			const scope = buildClientMetadata().scope ?? "";
			expect(USER_SCOPES).toEqual([
				"include:org.anthers.userPermissions",
				"include:org.anthers.creditConfirmation",
			]);
			expect(CREATOR_SCOPES).toEqual(["include:org.anthers.creatorPermissions"]);
			for (const asked of [...USER_SCOPES, ...CREATOR_SCOPES]) expect(scope).toContain(asked);
			// Retired, and so no longer declared: nothing may ask for it again.
			expect(scope).not.toContain("org.anthers.catalogPermissions");
			expect(scope).not.toContain("repo:*");
			expect(scope).not.toContain("transition:generic");
		} finally {
			if (prev === undefined) delete process.env.BASE_URL;
			else process.env.BASE_URL = prev;
		}
	});

	// 🚨 **The narrowness lives in the published Lexicons, so the guard reads them.** The scope
	// string names a document rather than saying what is asked for, and a test asserting on the
	// string would pass while that document quietly widened.
	//
	// ⚠️ **A published set can never be narrowed again**, so this reads the files that are
	// published rather than describing them: a `*` collection would be a permission over every
	// record the account will ever own, which is what this whole design avoids. And each set must
	// name exactly the collections the code judges a grant against, or a grant would be read as
	// covering records it does not.
	it("asks for exactly the collections the code writes, and the right actions, in each set", async () => {
		async function loadPermissionSet(name: string) {
			const set = (await Bun.file(`lexicons/org/anthers/${name}.json`).json()) as {
				id: string;
				defs: {
					main: {
						type: string;
						title: string;
						detail: string;
						permissions: {
							resource: string;
							collection?: string[];
							action?: string[];
							spaceType?: string;
							authority?: string;
							manage?: string[];
						}[];
					};
				};
			};
			expect(set.id).toBe(`org.anthers.${name}`);
			expect(set.defs.main.type).toBe("permission-set");
			expect(set.defs.main.permissions.length).toBeGreaterThan(0);
			expect(set.defs.main.title.length).toBeGreaterThan(0);
			expect(set.defs.main.detail.length).toBeGreaterThan(0);

			const repo = set.defs.main.permissions.find((permission) => permission.resource === "repo");
			expect(repo).toBeDefined();
			expect(repo?.collection).not.toContain("*");
			return {
				permissions: set.defs.main.permissions,
				repo: repo as {
					collection: string[];
					action: string[];
				},
			};
		}

		// The two record-writing tiers carry all three actions — their records are edited
		// (a post revised, a comment rewritten), so update is genuinely needed.
		const user = await loadPermissionSet("userPermissions");
		expect([...user.repo.action].sort()).toEqual(["create", "delete", "update"]);
		const creator = await loadPermissionSet("creatorPermissions");
		expect([...creator.repo.action].sort()).toEqual(["create", "delete", "update"]);

		// The credit-confirmation set is different by design: an acceptance is assent written
		// once, never edited — a change of heart is a withdraw and a fresh acceptance, so the
		// grant is create and delete and nothing more.
		const credit = await loadPermissionSet("creditConfirmation");
		expect([...credit.repo.action].sort()).toEqual(["create", "delete"]);

		// The user tier is spread across two permission sets: the original user records and the
		// credit-confirmation set that lets Anthers publish an acceptance in the user's repo.
		const userCollections = user.repo.collection;
		const creditCollections = credit.repo.collection;
		const creatorCollections = creator.repo.collection;
		expect([...new Set([...userCollections, ...creditCollections])].sort()).toEqual(
			[...USER_COLLECTIONS].sort(),
		);
		expect([...creatorCollections].sort()).toEqual([...CREATOR_COLLECTIONS].sort());
		// The credit-confirmation set names only the collection an acceptance record lives in.
		expect([...creditCollections].sort()).toEqual([...CREDIT_CONFIRMATION_COLLECTIONS].sort());

		// The space permissions are what the beta client writes with. The user set covers the
		// account's own Library and the gated spaces it is a member of; the creator set covers
		// the creator's own space and each gated Work's space.
		const userSpaces = user.permissions.filter((permission) => permission.resource === "space");
		expect(userSpaces).toHaveLength(2);
		expect(userSpaces.find((p) => p.spaceType === "org.anthers.userSpace")).toMatchObject({
			authority: "self",
			action: ["read", "create", "update", "delete"],
			manage: ["create"],
		});
		expect(userSpaces.find((p) => p.spaceType === "org.anthers.creatorSpace")).toMatchObject({
			authority: "*",
			action: ["read"],
		});

		const creatorSpaces = creator.permissions.filter(
			(permission) => permission.resource === "space",
		);
		expect(creatorSpaces).toHaveLength(1);
		expect(creatorSpaces[0]).toMatchObject({
			spaceType: "org.anthers.creatorSpace",
			authority: "self",
			action: ["read", "create", "update", "delete"],
			collection: ["org.anthers.draft", "org.anthers.manifest"],
			manage: ["create", "update", "delete"],
		});
	});
});

describe("asking for the permission", () => {
	it("authorizes against the DID on the account, never the handle in the request", async () => {
		const user = await makeUser("sub");
		const token = await createSession(user.id, undefined, undefined);

		const res = await startAuth(
			// 🚨 A handle belonging to somebody else entirely. It must not be resolved.
			{ handle: "victim.bsky.social", intent: "publish" },
			token,
		);
		expect(res.status).toBe(200);
		expect(lastAuthorize?.input).toBe(did("sub"));
		// Both sets, the user's alongside the creator's, because one request replaces the last.
		expect(lastAuthorize?.options.scope).toBe(
			`atproto ${[...USER_SCOPES, ...CREATOR_SCOPES].join(" ")}`,
		);
	});

	// 🚨 **The one that matters, and the one an earlier version of this got backwards.** One
	// session is stored per DID and each authorization replaces the last, so a sign-in asking
	// for identity alone would throw away a permission this creator had already granted — and
	// the first sign anybody would get is a listing that stopped updating.
	it("carries the creator permission through a later sign-in", async () => {
		const user = await makeUser("back", { creatorMode: true });
		await seedSession(did("back"), user.id);

		await startAuth({ handle: did("back"), intent: "login" });
		expect(lastAuthorize?.options.scope).toContain(CREATOR_SCOPE);
	});

	// ⚠️ And the other half: a user is never asked for permission over a kind of record they
	// will never write. Asking everybody would be the easy way to make the test above pass.
	// A user's own records are Anthers working, so every user is asked for them — and never
	// for the creator set, over records they will not make.
	it("asks a user for their own records and not for the creator permission", async () => {
		const user = await makeUser("read", { creatorMode: false });
		await seedSession(did("read"), user.id);

		await startAuth({ handle: did("read"), intent: "login" });
		expect(lastAuthorize?.options.scope).toBe(`atproto ${USER_SCOPES.join(" ")}`);
	});

	it("refuses when nobody is signed in", async () => {
		const res = await startAuth({ handle: "me.bsky.social", intent: "publish" });
		expect(res.status).toBe(401);
	});

	it("needs no handle at all, and still requires one from every other intent", async () => {
		const user = await makeUser("nohandle", { creatorMode: true });
		const token = await createSession(user.id, undefined, undefined);

		expect((await startAuth({ intent: "publish" }, token)).status).toBe(200);
		expect(lastAuthorize?.input).toBe(did("nohandle"));
		// ⚠️ Optional in the schema, required by the handler — a sign-in with no handle has
		// nothing to resolve, and answering 400 says so rather than failing deeper in the SDK.
		expect((await startAuth({ intent: "login" })).status).toBe(400);
	});

	// 🚨 **The shell's enrollment is bound to the account its bearer names, not the browser's
	// session.** A link somebody else composed cannot choose whose repository is written: the
	// start refuses without a valid session, and the grant then authorizes against the account
	// the enrollment carries.
	it("binds a shell's publishing grant to the account its bearer names", async () => {
		const user = await makeUser("bind");
		const token = await createSession(user.id, undefined, undefined);
		const challenge = await pkceChallenge(`${RUN}-bind-verifier`);

		const unauthenticated = await app.request("/api/auth/desktop/start", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				challenge,
				label: `${RUN} bound phone`,
				purpose: "publish",
			}),
		});
		expect(unauthenticated.status).toBe(401);

		// A cookie is not enough: this route is CSRF-exempt, so accepting one would let a
		// cross-site request bind the enrollment to the browser's account.
		const cookieOnly = await app.request("/api/auth/desktop/start", {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Cookie: `session=${token}`,
			},
			body: JSON.stringify({
				challenge,
				label: `${RUN} cookie phone`,
				purpose: "publish",
			}),
		});
		expect(cookieOnly.status).toBe(401);

		const start = await app.request("/api/auth/desktop/start", {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify({
				challenge,
				label: `${RUN} bound phone`,
				purpose: "publish",
			}),
		});
		expect(start.status).toBe(201);

		// The browser that opens the page may be signed out entirely; the enrollment names
		// the account, so the grant uses it rather than a cookie.
		const res = await app.request("/api/atproto/auth", {
			method: "POST",
			headers: { "Content-Type": "application/json", Origin: "http://localhost:3000" },
			body: JSON.stringify({ intent: "publish", deviceChallenge: challenge }),
		});
		expect(res.status).toBe(200);
		expect(lastAuthorize?.input).toBe(did("bind"));
	});

	// A user giving back the permission for their comments, reviews, votes and follows. The
	// switch gates asking creators to publish and nothing else, and a user is asked only for the
	// user tier.
	it("asks a user for the user tier alone, whatever the publishing switch says", async () => {
		const user = await makeUser("rgrant", { creatorMode: false });
		const token = await createSession(user.id, undefined, undefined);
		delete process.env.ATPROTO_PUBLISH_ENABLED;
		try {
			const res = await startAuth({ intent: "publish", next: "/posts/somewhere" }, token);
			expect(res.status).toBe(200);
			expect(lastAuthorize?.options.scope).toBe(`atproto ${USER_SCOPES.join(" ")}`);
		} finally {
			process.env.ATPROTO_PUBLISH_ENABLED = "true";
		}
	});

	it("refuses while the door is shut, without sending anybody to Bluesky first", async () => {
		const user = await makeUser("shut");
		const token = await createSession(user.id, undefined, undefined);
		delete process.env.ATPROTO_PUBLISH_ENABLED;
		try {
			const res = await startAuth({ handle: "me.bsky.social", intent: "publish" }, token);
			expect(res.status).toBe(403);
		} finally {
			process.env.ATPROTO_PUBLISH_ENABLED = "true";
		}
	});
});

describe("coming back from the consent screen", () => {
	it("records the grant and reports it", async () => {
		const user = await makeUser("yes");
		await seedSession(did("yes"), user.id);

		const url = await runCallback({
			did: did("yes"),
			scope: GRANTED,
			state: JSON.stringify({ intent: "publish", userId: user.id }),
		});
		expect(url.searchParams.get("success")).toBe("publishing");
		expect(await grantedScopeFor(did("yes"))).toBe(GRANTED);

		const state = await publishingStateFor(user.id);
		expect(state.route).toBe("granted");
	});

	it("reports a decline as one, and records what actually came back", async () => {
		const user = await makeUser("no");
		await seedSession(did("no"), user.id);

		const url = await runCallback({
			did: did("no"),
			// The authorization server handing back less than was asked for.
			scope: "atproto",
			state: JSON.stringify({ intent: "publish", userId: user.id }),
		});
		expect(url.searchParams.get("success")).toBe("publish_declined");
		expect(url.searchParams.get("error")).toBeNull();
		expect(await grantedScopeFor(did("no"))).toBe("atproto");
		expect((await publishingStateFor(user.id)).route).toBe("ungranted");
	});

	// 🚨 A grant made under the retired catalog set covers Works and nothing else. Reading it as
	// publishing being on would leave every post and project quietly unwritten, so it reads as the
	// state a creator can act on: asked again.
	// 🚨 **Deny is how a real consent screen declines**, and it arrives as an error rather than as
	// a narrower grant. Reported as an error, it showed a signed-in creator "sign-in didn't work".
	it("reports pressing Deny as a decline, not as a failed sign-in", async () => {
		const user = await makeUser("deny");
		const denied = async (intent: string) => {
			const nonce = crypto.randomUUID();
			const state = JSON.stringify({
				intent,
				userId: user.id,
				next: "/creator/catalog",
				nonce,
			});
			nextCallbackError = new OAuthCallbackError(
				new URLSearchParams({ error: "access_denied", state }),
				undefined,
				state,
			);
			const res = await app.request(
				`/api/atproto/callback?error=access_denied&state=${encodeURIComponent(state)}`,
				{ headers: { Cookie: `atproto_oauth_state=${nonce}` } },
			);
			expect(res.status).toBe(302);
			return new URL(res.headers.get("location") as string);
		};

		const publish = await denied("publish");
		expect(publish.searchParams.get("success")).toBe("publish_declined");
		expect(publish.searchParams.get("error")).toBeNull();
		expect(publish.searchParams.get("next")).toBe("/creator/catalog");
		expect((await publishingStateFor(user.id)).route).toBe("ungranted");

		// A denied sign-in is still a round trip that did not happen.
		const login = await denied("login");
		expect(login.searchParams.get("success")).toBeNull();
		expect(login.searchParams.get("error")).toBeTruthy();
	});

	// ⚠️ Judged against the creator tier, every user's answer would read as a decline.
	it("records a user's grant of the user tier as given, and sends them back where they were", async () => {
		const user = await makeUser("rback", { creatorMode: false });
		await seedSession(did("rback"), user.id);

		const url = await runCallback({
			did: did("rback"),
			scope: `atproto ${USER_SCOPE_EXPANDED}`,
			state: JSON.stringify({ intent: "publish", userId: user.id, next: "/posts/somewhere" }),
		});
		expect(url.searchParams.get("success")).toBe("publishing");
		expect(url.searchParams.get("next")).toBe("/posts/somewhere");
		expect((await publishingStateFor(user.id)).interactions).toBe("granted");
	});

	it("treats a grant under the retired catalog set as needing to be asked again", async () => {
		const user = await makeUser("old");
		await seedSession(did("old"), user.id);

		const url = await runCallback({
			did: did("old"),
			scope: WORK_ONLY,
			state: JSON.stringify({ intent: "publish", userId: user.id }),
		});
		expect(url.searchParams.get("success")).toBe("publish_declined");
		expect((await publishingStateFor(user.id)).route).toBe("ungranted");
	});

	it("refuses an identity that is not the one linked to the account", async () => {
		// 🚨 Somebody signed in as themselves who authorizes as a different Bluesky account.
		// Granting anyway would point this creator's catalog at that account's repository.
		const user = await makeUser("mix");
		await seedSession(did("stranger"));

		const url = await runCallback({
			did: did("stranger"),
			scope: GRANTED,
			state: JSON.stringify({ intent: "publish", userId: user.id }),
		});
		expect(url.searchParams.get("error")).toBe("wrong_identity");
		expect((await publishingStateFor(user.id)).route).toBe("ungranted");
	});

	// 🚨 **The state nothing used to name.** A hosted account with no session and no password
	// cannot be written to at all, so every publish and listing fails at the write and retries,
	// and the only symptom is content that never reaches the network. The Creator side and the identity
	// card read this to say so before anybody tries; it is a database read, never a node call.
	it("says when a hosted identity has no credential at all, and only then", async () => {
		const user = await makeUser("cred", { identity: "hosted" });

		// A fresh hosted account holds the session signup sealed, so there is something to write with.
		expect((await publishingStateFor(user.id)).hostedCredential).toBe("on_file");

		await db
			.update(hostedAccounts)
			.set({ sealedSession: null })
			.where(eq(hostedAccounts.did, did("cred")));
		expect((await publishingStateFor(user.id)).hostedCredential).toBe("missing");

		// A brought identity is not hosted at all, so the question does not apply to it.
		const brought = await makeUser("cred2");
		expect((await publishingStateFor(brought.id)).hostedCredential).toBeNull();
	});

	it("refuses an account whose identity Anthers hosts", async () => {
		const user = await makeUser("host", { identity: "hosted" });
		await seedSession(did("host"), user.id);

		const url = await runCallback({
			did: did("host"),
			scope: GRANTED,
			state: JSON.stringify({ intent: "publish", userId: user.id }),
		});
		expect(url.searchParams.get("error")).toBe("hosted");
	});

	// 🚨 The quiet one. Nothing else in the system would notice this happening.
	it("narrows the record when a later sign-in replaces the session", async () => {
		const user = await makeUser("nar");
		await seedSession(did("nar"), user.id);

		await runCallback({
			did: did("nar"),
			scope: GRANTED,
			state: JSON.stringify({ intent: "publish", userId: user.id }),
		});
		expect((await publishingStateFor(user.id)).route).toBe("granted");

		// The same person signing in with Bluesky a week later. The token that replaces the
		// stored one carries identity alone, and what is recorded has to say so.
		await runCallback({
			did: did("nar"),
			scope: "atproto",
			state: JSON.stringify({ intent: "login" }),
		});
		expect(await grantedScopeFor(did("nar"))).toBe("atproto");
		expect((await publishingStateFor(user.id)).route).toBe("ungranted");
	});

	// 🚨 **The shell's half.** A packaged app opened the grant with a PKCE challenge and cannot
	// render the browser's result page, so the callback has to hand it a code — the same answer
	// the sign-in branch gives. Without this the app's poll waits out its deadline while the
	// grant sits recorded on the server.
	it("mints the app's code for a grant that a packaged shell started", async () => {
		const user = await makeUser("shly");
		await seedSession(did("shly"), user.id);
		const verifier = `${RUN}-shell-verifier`;
		const challenge = await pkceChallenge(verifier);
		await startDesktopAuth(challenge, `${RUN} phone`, "publish", user.id);

		const url = await runCallback({
			did: did("shly"),
			scope: GRANTED,
			state: JSON.stringify({
				intent: "publish",
				userId: user.id,
				deviceChallenge: challenge,
			}),
		});
		expect(url.pathname).toBe("/auth/callback");
		const code = url.searchParams.get("code");
		expect(code).toBeTruthy();
		const token = await redeemDesktopAuth(code as string, verifier);
		expect(token).toBeTruthy();
		expect((await validateSession(token as string))?.user.id).toBe(user.id);
		expect(await grantedScopeFor(did("shly"))).toBe(GRANTED);
	});

	it("mints the app's code when a packaged shell's grant is declined", async () => {
		const user = await makeUser("shln");
		await seedSession(did("shln"), user.id);
		const verifier = `${RUN}-declined-verifier`;
		const challenge = await pkceChallenge(verifier);
		await startDesktopAuth(challenge, `${RUN} declined phone`, "publish", user.id);

		const url = await runCallback({
			did: did("shln"),
			scope: "atproto",
			state: JSON.stringify({
				intent: "publish",
				userId: user.id,
				deviceChallenge: challenge,
			}),
		});
		expect(url.pathname).toBe("/auth/callback");
		const code = url.searchParams.get("code");
		expect(code).toBeTruthy();
		expect(await redeemDesktopAuth(code as string, verifier)).toBeTruthy();
		expect((await publishingStateFor(user.id)).route).toBe("ungranted");
	});
});

describe("opening a writer over a creator's own grant", () => {
	it("is quiet about an identity that has granted nothing", async () => {
		const user = await makeUser("ung");
		await seedSession(did("ung"), user.id);
		expect(await oauthWriterFor(user.id, [WORK_COLLECTION])).toEqual({
			writer: null,
			reason: "not_granted",
		});
	});

	it("is quiet about a grant that covers only some of the actions", async () => {
		// ⚠️ Create and delete but not update — the probe's own scope. A listing could go up
		// and come down and could never be corrected, so this is not a usable grant.
		const user = await makeUser("half");
		await seedSession(did("half"), user.id);
		await db
			.update(atprotoSessions)
			.set({ scope: "atproto repo:org.anthers.work?action=create&action=delete" })
			.where(eq(atprotoSessions.did, did("half")));
		expect(await oauthWriterFor(user.id, [WORK_COLLECTION])).toEqual({
			writer: null,
			reason: "not_granted",
		});
	});
	// 🚨 **A grant is per collection, and a writer is judged against what it is opened FOR.** The
	// gate used to check Work listings whatever the caller was about to write, so a creator who had
	// granted only that got a writer for their posts too — which their own server then refused, and
	// the refusal read as a permission withdrawn that had never been given.
	it("does not open a writer for posts on the strength of a grant over Work listings", async () => {
		const user = await makeUser("percol");
		await seedSession(did("percol"), user.id);
		await db
			.update(atprotoSessions)
			.set({ scope: WORK_ONLY })
			.where(eq(atprotoSessions.did, did("percol")));

		expect(await oauthWriterFor(user.id, [POST_COLLECTION])).toEqual({
			writer: null,
			reason: "not_granted",
		});
		// And one collection it lacks is enough to refuse a writer asked to cover two.
		expect(await oauthWriterFor(user.id, [WORK_COLLECTION, POST_COLLECTION])).toEqual({
			writer: null,
			reason: "not_granted",
		});
	});
});

describe("handing the permission back", () => {
	it("revokes when there is nothing on the network to take down", async () => {
		const user = await makeUser("quit");
		await seedSession(did("quit"), user.id);

		const result = await stopPublishingFor(user.id);
		expect(result).toEqual({ removed: 0, stranded: 0, revoked: true });
		expect(revoked).toContain(did("quit"));
		expect((await publishingStateFor(user.id)).route).toBe("ungranted");
	});

	// 🚨 The rule the whole ordering exists for. Deleting a record needs the permission being
	// handed back, so a revocation that ran anyway would leave this listing advertising a Work
	// to a network Anthers could no longer reach — for good, with nothing anybody could press.
	it("keeps the permission when a listing could not be taken down", async () => {
		const user = await makeUser("strand");
		await seedSession(did("strand"), user.id);
		const work = await insertWork({ creatorId: user.id, type: "game" });
		await db
			.update(works)
			.set({ atprotoUri: `at://${did("strand")}/org.anthers.work/abc123` })
			.where(eq(works.id, work.id));

		// No grant on file, so no writer can be opened — the state a creator who revoked at
		// Bluesky first would arrive in.
		const result = await stopPublishingFor(user.id);
		expect(result).toEqual({ removed: 0, stranded: 1, revoked: false });
		expect(revoked).not.toContain(did("strand"));

		// ⚠️ And the column still remembers where the record is, which is the only thing that
		// makes finishing the job possible after the creator grants again.
		const [row] = await db
			.select({ uri: works.atprotoUri })
			.from(works)
			.where(eq(works.id, work.id));
		expect(row.uri).toBe(`at://${did("strand")}/org.anthers.work/abc123`);

		await db.delete(works).where(eq(works.id, work.id));
	});

	// 🚨 **A creator with no Works at all, and the case the first implementation missed.** The
	// writer used to be opened only when a Work carried a URI, so a creator whose only records
	// were posts and projects took that branch, revoked cleanly, and left every one of them up —
	// answering "stop writing on my behalf" by handing back the only credential that could.
	it("takes posts and projects down too, and strands them rather than revoking", async () => {
		const user = await makeUser("prj");
		await seedSession(did("prj"), user.id);

		const { posts, projects } = await import("@anthers/db/schema");
		const [post] = await db
			.insert(posts)
			.values({
				creatorId: user.id,
				publicId: Date.now(),
				slug: `${RUN}-prj-post`,
				isPublished: true,
				publishedAt: new Date(),
				atprotoUri: `at://${did("prj")}/org.anthers.post/p1`,
			})
			.returning();
		const [project] = await db
			.insert(projects)
			.values({
				creatorId: user.id,
				slug: `${RUN}-prj-project`,
				title: "A Project",
				isPublished: true,
				atprotoUri: `at://${did("prj")}/org.anthers.project/j1`,
			})
			.returning();

		// No grant on file, so no writer can be opened — and there is not one Work in sight.
		const result = await stopPublishingFor(user.id);
		expect(result).toEqual({ removed: 0, stranded: 2, revoked: false });
		expect(revoked).not.toContain(did("prj"));

		await db.delete(posts).where(eq(posts.id, post.id));
		await db.delete(projects).where(eq(projects.id, project.id));
	});
});
