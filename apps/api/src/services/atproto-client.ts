// SPDX-License-Identifier: Apache-2.0
/**
 * The ATProto OAuth client, built on `@atproto/oauth-client` — the runtime-agnostic core
 * of the official SDK — with Bun-native crypto and Postgres-backed stores.
 *
 * 🚨 We deliberately do NOT use `@atproto/oauth-client-node`. It fails to import under Bun
 * with `webidl.util.markAsUncloneable is not a function`, raised from
 * `@atproto-labs/fetch-node`, which expects Node's real `undici` where Bun ships a shim
 * that lacks that function. The failure is at import time, so nothing downstream runs.
 *
 * That package turns out to be about fifty lines of glue over the core: a runtime
 * implementation built from `node:crypto`, a `node:dns` handle resolver, and a small store
 * wrapper that serializes the DPoP key. All three are reproduced below against Web Crypto
 * and DNS-over-HTTPS, both of which Bun has natively. Everything load-bearing — PAR, PKCE,
 * DPoP, nonce handling, token refresh, session management, identity resolution — comes
 * from the SDK, which is the point: this file is glue, not protocol.
 *
 * ⚠️ Anything imported here must be checked to IMPORT under Bun, not merely to install.
 * `bun add` reported success for `oauth-client-node` and it was broken.
 */

import { db } from "@anthers/db";
import { isDevCheckout } from "@anthers/db/dev-only";
import { atprotoOauthState, atprotoSessions } from "@anthers/db/schema";
import { JoseKey } from "@atproto/jwk-jose";
import {
	AtprotoDohHandleResolver,
	atprotoLoopbackClientMetadata,
	buildAtprotoLoopbackClientId,
	OAuthClient,
} from "@atproto/oauth-client";
import { eq, lt } from "drizzle-orm";
import { plcDirectoryUrl } from "../lib/atproto-network.js";
import { publicOrigin } from "../lib/deployment.js";
import { WORK_COLLECTION } from "./atproto-repo.js";
import { clientJwks } from "./client-attestation.js";
import { oauthClientAuthKey, oauthClientJwks, oauthClientKeyset } from "./oauth-client-key.js";
import { open, seal, secretBoxConfigured } from "./secret-box.js";

/** How long a half-finished authorization stays resumable. */
const STATE_TTL_MS = 60 * 60 * 1000;

/**
 * The SDK hands its stores a live `Key` object and expects one back. Only the private JWK
 * is serializable, so both stores round-trip through it. Lifted from
 * `@atproto/oauth-client-node`'s `toDpopKeyStore`, which is the whole of what it adds.
 */
function withDpopKey(store: {
	get: (k: string) => Promise<Record<string, unknown> | undefined>;
	set: (k: string, v: unknown) => Promise<void>;
	del: (k: string) => Promise<void>;
}) {
	return {
		async set(key: string, { dpopKey, ...data }: { dpopKey: JoseKey; [field: string]: unknown }) {
			const dpopJwk = dpopKey.privateJwk;
			if (!dpopJwk) throw new Error("Private DPoP JWK is missing.");
			await store.set(key, { ...data, dpopJwk });
		},
		async get(key: string): Promise<(Record<string, unknown> & { dpopKey: JoseKey }) | undefined> {
			const found = await store.get(key);
			if (!found) return undefined;
			const { dpopJwk, ...data } = found;
			// Only ever written by `set` above, from a key's own `privateJwk`.
			const jwk = dpopJwk as Parameters<typeof JoseKey.fromJWK>[0];
			return { ...data, dpopKey: await JoseKey.fromJWK(jwk) };
		},
		del: (key: string) => store.del(key),
	};
}

/**
 * Pending authorizations, keyed by the OAuth `state` parameter. Replaces an in-process
 * `Map` that lost every in-flight flow on restart and broke outright the moment a callback
 * landed on a different instance than the initiation.
 */
export const oauthStateStore = withDpopKey({
	async get(key: string) {
		const [row] = await db
			.select()
			.from(atprotoOauthState)
			.where(eq(atprotoOauthState.key, key))
			.limit(1);
		if (!row) return undefined;
		// An expired row is treated as absent rather than deleted here, so a `get` stays a
		// read; the sweep below is the only writer that removes them.
		if (Date.now() - row.createdAt.getTime() > STATE_TTL_MS) return undefined;
		return row.state as Record<string, unknown>;
	},
	async set(key: string, value: unknown) {
		await db
			.insert(atprotoOauthState)
			.values({ key, state: value as object })
			.onConflictDoUpdate({ target: atprotoOauthState.key, set: { state: value as object } });
	},
	async del(key: string) {
		await db.delete(atprotoOauthState).where(eq(atprotoOauthState.key, key));
	},
});

/** Drop authorizations nobody came back for. Called opportunistically on each initiation. */
export async function sweepExpiredOauthState(): Promise<void> {
	await db
		.delete(atprotoOauthState)
		.where(lt(atprotoOauthState.createdAt, new Date(Date.now() - STATE_TTL_MS)));
}

/**
 * Live sessions, keyed by DID. The SDK addresses this by token subject and knows nothing
 * about Anthers accounts, which is why the row can exist before the account does; the
 * caller reconciles `userId` afterwards via `attachSessionToUser`.
 */
/**
 * Seal an ATProto session before it reaches the database, or open one on the way back.
 *
 * 🚨 **The session is not an ordinary object.** It carries the access token, the refresh
 * token and the DPoP private key, so a database dump or a read-only SQL credential is
 * repository write access without cracking anything. The hosted PDS session has been sealed
 * with `HOSTED_ACCOUNT_KEY` since it was built; this closes the same gap for the OAuth
 * session.
 *
 * A row written before this change is a plain JSON object, not a sealed string. It is read
 * as-is and resealed on the next write, so an existing sign-in survives the deploy.
 */
function sealedAtprotoSession(value: unknown): object {
	if (!secretBoxConfigured()) {
		if (!isDevCheckout()) {
			throw new Error("HOSTED_ACCOUNT_KEY is required to seal an ATProto session.");
		}
		return value as object;
	}
	return seal(JSON.stringify(value)) as unknown as object;
}

function openedAtprotoSession(value: unknown): Record<string, unknown> | undefined {
	if (value == null) return undefined;
	if (typeof value !== "string") return value as Record<string, unknown>;
	try {
		return JSON.parse(open(value)) as Record<string, unknown>;
	} catch {
		return undefined;
	}
}

export const oauthSessionStore = withDpopKey({
	async get(did: string) {
		const [row] = await db
			.select()
			.from(atprotoSessions)
			.where(eq(atprotoSessions.did, did))
			.limit(1);
		return openedAtprotoSession(row?.session);
	},
	async set(did: string, value: unknown) {
		await db
			.insert(atprotoSessions)
			.values({ did, session: sealedAtprotoSession(value) })
			.onConflictDoUpdate({
				target: atprotoSessions.did,
				set: { session: sealedAtprotoSession(value), updatedAt: new Date() },
			});
	},
	async del(did: string) {
		await db.delete(atprotoSessions).where(eq(atprotoSessions.did, did));
	},
});

/** Point a stored session at the Anthers account it belongs to. */
export async function attachSessionToUser(did: string, userId: number): Promise<void> {
	await db
		.update(atprotoSessions)
		.set({ userId, updatedAt: new Date() })
		.where(eq(atprotoSessions.did, did));
}

/**
 * Write down what the authorization server actually granted for this DID.
 *
 * 🚨 **Called on EVERY callback, not only the one that asked for something.** The column
 * describes the session stored beside it, and a session is replaced wholesale by each new
 * authorization — so a sign-in after a publishing grant leaves an identity-only token, and a
 * column that was only written by the publishing flow would go on claiming a permission the
 * token no longer carries. Every caller passing what it was told is what keeps it honest.
 *
 * ⚠️ **Best-effort, and a failure is not the caller's problem.** This runs in the middle of
 * signing somebody in; a column that failed to update is a creator who has to grant publishing
 * again, which is a far smaller harm than a sign-in that failed over bookkeeping.
 */
export async function recordGrantedScope(did: string, scope: string | null): Promise<void> {
	try {
		await db
			.update(atprotoSessions)
			.set({ scope, updatedAt: new Date() })
			.where(eq(atprotoSessions.did, did));
	} catch (err) {
		console.error(
			`[atproto] could not record the granted scope for ${did}: ` +
				`${err instanceof Error ? err.message : String(err)}`,
		);
	}
}

/**
 * Read what the stored session for this DID was granted, as an unparsed string.
 *
 * ⚠️ **Null means nothing is known, never that nothing was granted.** A row written before the
 * column existed answers the same way as one whose token would not report itself, and both
 * have to be treated as "no permission on file" — the alternative is a caller that tries a
 * write it has no reason to believe will work.
 */
export async function grantedScopeFor(did: string): Promise<string | null> {
	const [row] = await db
		.select({ scope: atprotoSessions.scope })
		.from(atprotoSessions)
		.where(eq(atprotoSessions.did, did))
		.limit(1);
	return row?.scope ?? null;
}

/**
 * Whether this account has ever completed an OAuth authorization, whatever it granted.
 *
 * 🚨 **The distinction from {@link grantedScopeFor} is what makes revocation real for a hosted
 * identity.** A missing scope and a withdrawn grant both read as null, but one means "this person
 * has never authorized Anthers through their server" and the other means "they did, and have now
 * taken it back". The writer may fall back to the hub's own session only in the first case;
 * falling back in the second would make the withdrawal cosmetic.
 *
 * ⚠️ **Keyed on `userId`, not on the DID alone.** A session written by the OAuth callback before
 * an account exists has a null `userId`; that is a pending signup, not a grant belonging to
 * anybody, and it must not count.
 */
export async function hasRecordedGrant(userId: number): Promise<boolean> {
	const [row] = await db
		.select({ id: atprotoSessions.id })
		.from(atprotoSessions)
		.where(eq(atprotoSessions.userId, userId))
		.limit(1);
	return row !== undefined;
}

/**
 * The API's own public origin, which is what an authorization server will fetch client
 * metadata from and redirect back to.
 *
 * 🚨 `BASE_URL` is declared nowhere in `.do/app.yaml`, so in production it is unset — and
 * the previous code fell straight back to `http://localhost:8000`. Production therefore
 * advertised `client_id: http://localhost:8000/api/atproto/client-metadata.json`, which no
 * authorization server would accept. This flow could never have worked in production, and
 * nothing said so, because nothing in the UI called it.
 *
 * `FRONTEND_URL` is set in production and is the right answer: the SPA and the API share
 * one origin there, with `/api` ingress-routed (`${APP_URL}`, which resolves to the PRIMARY
 * domain — `https://anthers.org`). In development they do not share an origin, so the API's
 * own port is used instead.
 *
 * 🚨 **The `FRONTEND_URL` fallback was gated on `NODE_ENV === "production"` until
 * 2026-08-22, and `NODE_ENV` IS SET NOWHERE IN `.do/app.yaml`.** So the guard was false in
 * production, the fallback never ran, and production went on serving the loopback identity
 * the fix was written to remove — verified by curling the live metadata document minutes
 * after the deploy. The fix reproduced the bug it was fixing, one level up: the first
 * version read the wrong variable, the second read the right one behind a condition nobody
 * had checked.
 *
 * ⭐ **So the shape of the answer is "detect the thing itself, never a proxy for it".** An
 * https `FRONTEND_URL` *is* what "we are deployed somewhere public" means; `NODE_ENV` is a
 * label somebody has to remember to set, and nobody did. The environment is now inferred
 * from the origin rather than asserted alongside it, and there is no configuration whose
 * absence silently downgrades a protocol identity.
 *
 * ⭐ **That test generalized on 2026-08-23**, when the CORS/CSRF allowlist and both cookie
 * writers were found asking `NODE_ENV` the same question and getting the same wrong answer.
 * `publicOrigin()` in `lib/deployment.ts` is where it lives now, so the API has one
 * definition of "public" rather than four descriptions of it that can drift.
 *
 * 🚨 **The refusal cannot read the origin, because a missing origin is the failure it
 * exists for.** It reads the deployment's shape instead — `isDevCheckout()`, true only where
 * the repository's own root files exist, which no deployed container carries — so a
 * deployment that has lost its origin throws rather than advertising a loopback client
 * identity. A refusal gated on `NODE_ENV` looks the same and can never fire here, because
 * production sets no `NODE_ENV`; `scripts/node-env-guard.test.ts` refuses that branch.
 *
 * Both inputs are injectable so each outcome is testable from a checkout, where the default
 * shape always answers "not deployed".
 */
export function getBaseUrl(
	env: Record<string, string | undefined> = process.env,
	deployed: boolean = !isDevCheckout(import.meta.dir),
): string {
	const explicit = env.BASE_URL;
	if (explicit) return explicit.replace(/\/+$/, "");

	// Any https origin means this is deployed and reachable.
	const frontend = publicOrigin(env);
	if (frontend) return frontend;

	if (deployed) {
		throw new Error(
			"ATProto OAuth needs an https origin: set BASE_URL, or FRONTEND_URL to the public site.",
		);
	}

	return "http://localhost:8000";
}

/**
 * The narrow scope that grants read access to the account's address, and nothing else.
 *
 * ⚠️ It lives here rather than in `services/atproto.ts` because the client metadata below
 * has to declare it, and that module imports THIS one — the other direction would be a
 * cycle.
 */
export const EMAIL_SCOPE = "transition:email";

/**
 * The permission set a user's own records are asked for under: comments, reviews, votes and
 * follows, in their own repository.
 */
export const USER_PERMISSION_SET = "org.anthers.userPermissions";

/** The permission set a creator's catalog is asked for under: projects, Works and posts. */
export const CREATOR_PERMISSION_SET = "org.anthers.creatorPermissions";

/**
 * The permission set a contributor is asked for under when they accept credit for a work:
 * Anthers writes an acceptance record in the contributor's own repository.
 */
export const CREDIT_CONFIRMATION_PERMISSION_SET = "org.anthers.creditConfirmation";

/**
 * The collections each set names, which is what a granted scope is actually judged against.
 *
 * 🚨 **A granted scope comes back as its EXPANSION, never as the set's name**, so nothing may
 * compare what was granted against the `include:` string. `services/atproto-scope.ts` reads the
 * expansion semantically, and these lists are what it is asked about. A test holds each list to
 * the collections its published Lexicon names, so the two cannot drift.
 */
export const USER_COLLECTIONS: readonly string[] = [
	"org.anthers.comment",
	"org.anthers.review",
	"org.anthers.vote",
	"org.anthers.follow",
	"org.anthers.creditAcceptance",
];

/** The collections the credit-confirmation permission set names on its own. */
export const CREDIT_CONFIRMATION_COLLECTIONS: readonly string[] = ["org.anthers.creditAcceptance"];
export const CREATOR_COLLECTIONS: readonly string[] = [
	"org.anthers.project",
	WORK_COLLECTION,
	"org.anthers.post",
];

/**
 * The records Anthers writes on behalf of **anybody** with an identity.
 *
 * ⭐ **Asked for by naming a published Lexicon rather than by spelling out a scope string, so
 * that the consent screen has something to render**: a title and a sentence rather than
 * `repo?collection=…&action=…`, which is machine output nobody should be asked to agree to.
 * `include:` was confirmed resolved and expanded by bsky.social on 2026-09-11, for the set this
 * one replaces.
 *
 * 🚨 **Asked for at every door that establishes an identity, and never kept back.** Follows,
 * comments, reviews and votes belong in the user's own repository — see `71.02 User Records in
 * the Atmosphere` — and a record in your repository is Anthers working, not an extra somebody
 * opts into.
 */
export const USER_SCOPES: readonly string[] = [
	`include:${USER_PERMISSION_SET}`,
	`include:${CREDIT_CONFIRMATION_PERMISSION_SET}`,
];

/**
 * The records Anthers writes on behalf of somebody who publishes.
 *
 * ⚠️ **Asked for alongside {@link USER_SCOPES}, never instead of them.** One OAuth session is
 * stored per DID and each authorization replaces the last, so a creator request naming only
 * this set would destroy the user grant and leave somebody unable to comment as a consequence
 * of becoming a creator. {@link scopeFor} spreads both, so the creator ask is a superset by
 * construction.
 */
export const CREATOR_SCOPES: readonly string[] = [`include:${CREATOR_PERMISSION_SET}`];

/**
 * The same two permissions written out — what a server hands back, and the fallback for an
 * authorization server that does not understand a permission-set reference.
 *
 * ⚠️ **Not requested.** Every action is granted by default, which is why no `action` parameter
 * appears: proposal 0011 reads its absence as all three, and a grant that could publish but not
 * withdraw would leave records up that their owners had taken back.
 */
export const USER_SCOPE_EXPANDED = `repo?${USER_COLLECTIONS.map((c) => `collection=${c}`).join("&")}`;
export const CREATOR_SCOPE_EXPANDED = `repo?${CREATOR_COLLECTIONS.map((c) => `collection=${c}`).join("&")}`;

/**
 * What to ask an account for, as one scope string.
 *
 * 🚨 **Every door that establishes an identity asks for the SAME set, and that is the whole
 * design.** One OAuth session is stored per DID and each authorization replaces the last, so a
 * sign-in that asked for less would quietly throw away a permission the person had already
 * given — and the next listing would simply stop updating. An authorization server that already
 * holds this exact grant redirects straight back through without prompting, so re-asking costs
 * a returning person nothing; asking for less costs them the feature.
 *
 * ⚠️ **The creator tier is the one thing that is asked for separately**, because it is the one
 * permission most accounts have no use for. Somebody who becomes a creator is asked once, at
 * that moment, and every sign-in afterwards carries it.
 */
export function scopeFor(opts: { creator?: boolean; email?: boolean }): string {
	return [
		"atproto",
		...(opts.email ? [EMAIL_SCOPE] : []),
		...USER_SCOPES,
		...(opts.creator ? CREATOR_SCOPES : []),
	].join(" ");
}

/**
 * Every scope this client may EVER request, in one string.
 *
 * 🚨 **Client metadata's `scope` is the SUPERSET a client is allowed to ask for — not what
 * it asks for on any given flow.** It declared `atproto` alone until 2026-08-22, so the
 * signup intent's `atproto transition:email` was refused by the authorization server with
 * `invalid_scope: Scope "transition:email" is not declared in the client metadata`. The
 * per-flow scope is the `scope` argument to `authorize()`, and that is where the narrowing
 * belongs; this is the registration.
 *
 * ⚠️ **Declaring a scope here does NOT put it on anybody's consent screen.** The screen
 * renders what the *authorization request* asks for, so signing in still shows identity
 * alone — the property the old value was trying to protect, protected in the right place.
 *
 * 🚨 **`transition:generic` must never appear here.** It is App-Password-equivalent access
 * to a creator's whole account, and declaring it would let any future call request it
 * without a second thought. A test asserts its absence.
 *
 * ⭐ **Every permission set a door may ask for is declared here first**, because an undeclared
 * scope is refused at the authorization server with `invalid_scope` — which is how
 * `transition:email` failed on 2026-08-22. What each door actually asks
 * for is {@link scopeFor}.
 */
const DECLARED_SCOPE = ["atproto", EMAIL_SCOPE, ...USER_SCOPES, ...CREATOR_SCOPES].join(" ");

/**
 * Client metadata, served at `/api/atproto/client-metadata.json` and fetched by every
 * authorization server we talk to. `client_id` MUST be the URL this document is served
 * from — that is what makes the client discoverable without registration.
 */
export function buildClientMetadata() {
	const baseUrl = getBaseUrl();
	const explicit = process.env.ATPROTO_CLIENT_ID?.trim();

	// ⭐ **An explicit client id is a discoverable document even in a checkout.** The staging
	// runs serve this metadata from a local server and name it as the client, because a space
	// authority resolves the client id by fetching it — and the loopback id below is a client
	// identifier, not a document. Production sets nothing here and uses its own https origin.
	if (explicit) return discoverableClientMetadata(explicit, baseUrl);

	// 🚨 An authorization server accepts exactly two shapes of `client_id`, and a plain
	// `http://localhost:8000/...` URL is NEITHER — it is not a discoverable https client and
	// not a well-formed loopback client. The SDK's own validator rejects it, which is how
	// this was found; before that, dev would have failed at the authorization server with a
	// far less obvious error. Production is https and takes the discoverable path.
	if (baseUrl.startsWith("http://")) {
		// Loopback clients are identified by a fixed origin carrying their parameters in the
		// query string, and their redirect must be a literal loopback IP — `localhost` is
		// not accepted as a redirect host.
		const port = new URL(baseUrl).port || "8000";
		const redirectUri = `http://127.0.0.1:${port}/api/atproto/callback`;
		return {
			...atprotoLoopbackClientMetadata(
				buildAtprotoLoopbackClientId({ redirect_uris: [redirectUri], scope: DECLARED_SCOPE }),
			),
			client_name: "Anthers (dev)",
		};
	}

	return discoverableClientMetadata(`${baseUrl}/api/atproto/client-metadata.json`, baseUrl);
}

/**
 * The discoverable document: a client id that is the URL this document is served from.
 *
 * `jwks` carries both of the app's public keys when they are present: the Space attestation
 * key, published so a space authority can verify the client attestation before it asks the
 * managing app anything, and the OAuth client-authentication key, published so authorization
 * servers can verify the `private_key_jwt` assertion. Each is absent only when this process has
 * no key for that role. With an OAuth key the client declares `private_key_jwt` and a two-year
 * session ceiling; without one it falls back to a public client with `none` and two-week
 * sessions. DPoP still binds every access token to its per-session key.
 */
function discoverableClientMetadata(clientId: string, baseUrl: string) {
	const origin = new URL(clientId);
	const attestationJwks = clientJwks();
	const oauthJwks = oauthClientJwks();
	const keys = [...(attestationJwks?.keys ?? []), ...(oauthJwks?.keys ?? [])];
	const confidential = oauthClientAuthKey() !== null;
	// RFC 8252 refuses `localhost` as a redirect host; a checkout's client id may still use
	// it, so the redirect names the loopback IP while the identity keeps the hostname.
	const redirectHost = origin.hostname === "localhost" ? "127.0.0.1" : origin.hostname;
	const redirectPort = origin.port ? `:${origin.port}` : "";
	return {
		client_id: clientId,
		client_name: "Anthers",
		client_uri: baseUrl,
		redirect_uris: [`${origin.protocol}//${redirectHost}${redirectPort}/api/atproto/callback`] as [
			string,
		],
		scope: DECLARED_SCOPE,
		grant_types: ["authorization_code", "refresh_token"] as ["authorization_code", "refresh_token"],
		response_types: ["code"] as ["code"],
		token_endpoint_auth_method: confidential ? ("private_key_jwt" as const) : ("none" as const),
		...(confidential ? { token_endpoint_auth_signing_alg: "ES256" as const } : {}),
		application_type: "web" as const,
		dpop_bound_access_tokens: true as const,
		...(keys.length > 0 ? { jwks: { keys } } : {}),
	};
}

let client: OAuthClient | undefined;

/**
 * How the client resolves handles and which servers it will talk to: the real network's rules
 * unless this is a checkout running on a local session's network.
 *
 * 🚨 **Decided by the checkout, never by `isPublicDeployment()`.** Accepting plain-HTTP
 * authorization servers and resolving handles through a named server are the lenient direction,
 * and `isPublicDeployment()` answers false for any process that has lost its `FRONTEND_URL` — so
 * leniency keyed on it would switch on in exactly the deployment that misplaced a variable. A
 * deployed container carries no checkout, so `isDevCheckout()` cannot be talked into it.
 *
 * Inside a checkout the local network's Bluesky stand-in serves plain HTTP and its handles resolve
 * over no DNS, so the session names a server that answers `resolveHandle` for them
 * (`ATPROTO_HANDLE_RESOLVER`). Without one — a checkout signing in with a real Bluesky account —
 * handles resolve over DNS-over-HTTPS as they do in production.
 */
export function localNetworkOptions(
	env: Record<string, string | undefined> = process.env,
	checkout: boolean = isDevCheckout(import.meta.dir),
): { allowHttp: boolean; handleResolver: string | AtprotoDohHandleResolver } {
	const resolver = env.ATPROTO_HANDLE_RESOLVER?.trim();
	if (checkout && resolver) return { allowHttp: true, handleResolver: resolver };
	return {
		allowHttp: checkout,
		// DNS-over-HTTPS rather than `node:dns`, which Bun does not expose the same way and
		// which is the transitive reason the Node client cannot be used here.
		handleResolver: new AtprotoDohHandleResolver({
			dohEndpoint: env.ATPROTO_DOH_ENDPOINT ?? "https://cloudflare-dns.com/dns-query",
		}),
	};
}

/**
 * The shared client. Built lazily so importing this module never reaches the network or
 * requires configuration — the same reason `getStripe()` exists rather than a module-level
 * constant, and the same failure it avoids: "are we configured?" becoming a property of
 * the machine the tests happen to run on.
 */
export function getAtprotoClient(): OAuthClient {
	if (client) return client;
	const clientMetadata = buildClientMetadata();
	const keyset =
		clientMetadata.token_endpoint_auth_method === "private_key_jwt"
			? oauthClientKeyset()
			: undefined;
	client = new OAuthClient({
		clientMetadata,
		...(keyset ? { keyset } : {}),
		responseMode: "query",
		// The directory `did:plc` identities resolve in, which a local network points at its own.
		plcDirectoryUrl: plcDirectoryUrl(),
		...localNetworkOptions(),
		runtimeImplementation: {
			createKey: (algs: string[]) => JoseKey.generate(algs),
			getRandomValues: (length: number) => crypto.getRandomValues(new Uint8Array(length)),
			digest: async (bytes: Uint8Array, alg: { name: string }) =>
				new Uint8Array(
					await crypto.subtle.digest(alg.name.replace("sha", "SHA-"), bytes as BufferSource),
				),
		},
		stateStore: oauthStateStore as never,
		sessionStore: oauthSessionStore as never,
	});
	return client;
}

/** Test seam, mirroring `setStripeClient()`. */
export function setAtprotoClient(next: OAuthClient | undefined): void {
	client = next;
}

/**
 * Tell the authorization server this grant is over. Best-effort, and never throws.
 *
 * 🚨 **Revoke first, delete second, everywhere.** A local row removed without a revocation
 * leaves a live OAuth authorization on somebody's Bluesky account pointing at an Anthers that
 * no longer holds anything — and once the row is gone we cannot even find it to try again.
 * The reverse order fails safely: a revocation that succeeded against a row we then failed to
 * delete leaves a dead row, which the next sign-in overwrites.
 *
 * ⚠️ **The failure is swallowed on purpose, and the reason differs by caller.** At an unlink it
 * is because the server may already consider the grant gone. At an **erasure** it is stronger
 * than that: a revocation that fails must never leave an account undeleted, because somebody
 * asked to be forgotten and a third party's outage is not a reason to refuse them.
 */
export async function revokeAtprotoGrant(did: string): Promise<void> {
	try {
		await getAtprotoClient().revoke(did);
	} catch {
		// Nothing to do about it here. Every caller deletes its local rows regardless.
	}
}
