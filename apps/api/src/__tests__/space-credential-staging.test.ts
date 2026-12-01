// SPDX-License-Identifier: Apache-2.0
/**
 * The gated manifest against the beta's real PDS — the app's own read of another account's
 * space through the SDK's delegation, attestation, credential and MAC path.
 *
 * The credential mechanics belong to `@atproto/lex-space` now, so this suite holds the seam
 * the app still owns: the local gate, the managing app's `checkAccess` answer, and the record
 * the reader receives. Skipped unless `SPACE_STAGING_PDS_URL` names a beta server and
 * `SPACE_STAGING_PLC_URL` names the private PLC that resolves its DIDs.
 *
 *   SPACE_STAGING_PDS_URL=http://127.0.0.1:2683 \
 *   SPACE_STAGING_PLC_URL=http://127.0.0.1:2682 \
 *     bun test apps/api/src/__tests__/space-credential-staging.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { db } from "@anthers/db/client";
import { purchases, users, works } from "@anthers/db/schema";
import type { AtprotoDidResolver } from "@atproto/lex-space";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { createManagingAppRoutes } from "../routes/managing-app.js";
import { buildClientMetadata } from "../services/atproto-client.js";
import {
	attestableClientId,
	resetClientSigningKeyForTesting,
} from "../services/client-attestation.js";
import {
	CREATOR_SPACE_COLLECTIONS,
	GATED_MANIFEST_RKEY,
} from "../services/creator-space-records.js";
import { gatedManifestFor } from "../services/gated-manifest.js";
import { type ManagingAppIdentity, managingAppFor } from "../services/managing-app.js";
import type { ResolveDid } from "../services/service-auth.js";
import type { ResolveSpaceSession } from "../services/space-writer.js";
import { createAccount } from "./account-fixture.js";
import { purgeAccountsCreatedHere } from "./cleanup.js";
import { insertWork } from "./work-fixtures.js";

const PDS_URL = process.env.SPACE_STAGING_PDS_URL ?? null;
const PLC_URL = process.env.SPACE_STAGING_PLC_URL ?? "http://127.0.0.1:2682";
const staged = PDS_URL ? describe : describe.skip;

purgeAccountsCreatedHere();

interface Account {
	did: string;
	token: string;
	handle: string;
}

async function call<T = Record<string, unknown>>(
	method: string,
	options: { body?: unknown; params?: Record<string, string>; token?: string } = {},
): Promise<{ status: number; data: T }> {
	const url = new URL(`/xrpc/${method}`, PDS_URL as string);
	for (const [key, value] of Object.entries(options.params ?? {})) url.searchParams.set(key, value);
	const response = await fetch(url, {
		method: options.body === undefined ? "GET" : "POST",
		headers: {
			...(options.body === undefined ? {} : { "content-type": "application/json" }),
			...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
		},
		...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
	});
	const text = await response.text();
	return { status: response.status, data: (text ? JSON.parse(text) : {}) as T };
}

async function account(label: string): Promise<Account> {
	const name = `${label}-${crypto.randomUUID().slice(0, 6)}`;
	const created = await call<{ did: string; accessJwt: string; handle: string }>(
		"com.atproto.server.createAccount",
		{
			body: {
				handle: `${name}.spaces.test`,
				email: `${name}@example.com`,
				password: `read-${crypto.randomUUID()}`,
			},
		},
	);
	return {
		did: created.data.did,
		token: created.data.accessJwt,
		handle: created.data.handle,
	};
}

const resolveDid: ResolveDid = async (did) => {
	try {
		const response = await fetch(`${PLC_URL}/${encodeURIComponent(did)}`);
		if (!response.ok) return null;
		return (await response.json()) as Awaited<ReturnType<ResolveDid>>;
	} catch {
		return null;
	}
};

const didResolver: AtprotoDidResolver = {
	async resolve(did) {
		const document = await resolveDid(did);
		if (!document) throw new Error(`did not resolved: ${did}`);
		return document as never;
	},
};

const SAVED = {
	ATPROTO_CLIENT_ID: process.env.ATPROTO_CLIENT_ID,
	ATPROTO_CLIENT_JWK: process.env.ATPROTO_CLIENT_JWK,
};

staged("the gated manifest against a beta PDS", () => {
	let server: ReturnType<typeof Bun.serve> | undefined;
	let identity: ManagingAppIdentity;
	let clientId = "";
	let creator: Account;
	let reader: Account;
	let outsider: Account;
	let localCreatorId = 0;
	let localReaderId = 0;
	let localOutsiderId = 0;
	let workId = 0;
	let publicId = 0;
	let space = "";
	let resolveSession: ResolveSpaceSession;
	const intentIds: string[] = [];
	let authorizedDid = "";

	beforeAll(async () => {
		process.env.ATPROTO_CLIENT_JWK = JSON.stringify(
			await (async () => {
				const { p256 } = await import("@noble/curves/nist.js");
				const secretKey = p256.utils.randomSecretKey();
				const publicKey = p256.getPublicKey(secretKey, false);
				return {
					kty: "EC",
					crv: "P-256",
					x: Buffer.from(publicKey.slice(1, 33)).toString("base64url"),
					y: Buffer.from(publicKey.slice(33)).toString("base64url"),
					d: Buffer.from(secretKey).toString("base64url"),
					kid: "anthers-spaces-test",
				};
			})(),
		);
		resetClientSigningKeyForTesting();

		const app = new Hono()
			.get("/api/atproto/client-metadata.json", (c) => c.json(buildClientMetadata()))
			.route(
				"/",
				createManagingAppRoutes({
					resolveDid,
					authorize: async (query) => {
						const permitted = authorizedDid !== "" && query.userDid === authorizedDid;
						return {
							read: permitted,
							write: false,
							reason: permitted ? "entitled" : "not-entitled",
						};
					},
				}),
			);
		server = Bun.serve({ port: 0, fetch: app.fetch });
		process.env.ATPROTO_CLIENT_ID = `http://localhost:${server.port}/api/atproto/client-metadata.json`;
		resetClientSigningKeyForTesting();
		clientId = attestableClientId() as string;
		identity = managingAppFor(`http://localhost:${server.port}`);

		creator = await account("rc");
		reader = await account("rr");
		outsider = await account("ro");

		const creatorLocal = await createAccount(`read-creator-${Date.now().toString(36)}`);
		localCreatorId = creatorLocal.userId;
		await db
			.update(users)
			.set({ atprotoDid: creator.did, atprotoPdsUrl: PDS_URL })
			.where(eq(users.id, localCreatorId));
		const readerLocal = await createAccount(`read-reader-${Date.now().toString(36)}`);
		localReaderId = readerLocal.userId;
		await db
			.update(users)
			.set({ atprotoDid: reader.did, atprotoPdsUrl: PDS_URL })
			.where(eq(users.id, localReaderId));
		const outsiderLocal = await createAccount(`read-outsider-${Date.now().toString(36)}`);
		localOutsiderId = outsiderLocal.userId;
		await db
			.update(users)
			.set({ atprotoDid: outsider.did, atprotoPdsUrl: PDS_URL })
			.where(eq(users.id, localOutsiderId));

		const work = await insertWork({
			creatorId: localCreatorId,
			type: "text",
			title: "Nightjar",
			description: "A novel.",
			visibility: "released",
			access: [{ threshold: 0, allow: true, price: "5.00" }],
			sourceKey: `creators/${localCreatorId}/media/nightjar.epub`,
		});
		workId = work.id;
		publicId = work.publicId;
		const intent = `pi_reader_${Date.now()}`;
		intentIds.push(intent);
		await db.insert(purchases).values({
			buyerId: localReaderId,
			workId,
			creatorId: localCreatorId,
			workTitle: work.title,
			workType: work.type,
			workPublicId: publicId,
			type: "digital",
			amount: "5.00",
			processingFee: "0.45",
			salesTax: "0.00",
			creatorEarnings: "5.00",
			stripePaymentIntentId: intent,
			status: "completed",
		});

		const created = await call<{ space: string }>("com.atproto.space.createSpace", {
			token: creator.token,
			body: {
				spaceType: "org.anthers.creatorSpace",
				skey: String(publicId),
				policy: {
					$type: "com.atproto.managedspace.policy",
					managingApp: identity.serviceId,
				},
			},
		});
		if (!created.data.space) throw new Error(`space not created: ${JSON.stringify(created.data)}`);
		space = created.data.space;

		const manifest = await call<{ uri: string; cid: string }>("com.atproto.space.createRecord", {
			token: creator.token,
			body: {
				space,
				repo: creator.did,
				collection: CREATOR_SPACE_COLLECTIONS.manifest,
				rkey: GATED_MANIFEST_RKEY,
				validate: false,
				record: {
					$type: CREATOR_SPACE_COLLECTIONS.manifest,
					workId,
					publicId,
					url: `https://anthers.org/works/test-${publicId}`,
					title: "Nightjar",
					kind: "text",
					files: [
						{
							name: "nightjar.epub",
							key: `creators/${localCreatorId}/media/nightjar.epub`,
							bytes: 428_000,
							role: "source",
						},
					],
					updatedAt: new Date().toISOString(),
				},
			},
		});
		if (!manifest.data.uri)
			throw new Error(`manifest not written: ${JSON.stringify(manifest.data)}`);
		await db
			.update(works)
			.set({ gatedSpaceUri: space, manifestUri: manifest.data.uri })
			.where(eq(works.id, workId));

		resolveSession = async (id) =>
			id === localReaderId
				? { session: { did: reader.did, pdsUrl: PDS_URL as string, token: reader.token } }
				: { session: null, reason: "not_hosted" };
	});

	afterAll(async () => {
		if (creator?.token && space) {
			await call("com.atproto.space.deleteSpace", {
				body: { space },
				token: creator.token,
			}).catch(() => undefined);
		}
		server?.stop(true);
		for (const id of intentIds) {
			await db
				.delete(purchases)
				.where(eq(purchases.stripePaymentIntentId, id))
				.catch(() => undefined);
		}
		for (const key of Object.keys(SAVED) as Array<keyof typeof SAVED>) {
			if (SAVED[key] === undefined) delete process.env[key];
			else process.env[key] = SAVED[key];
		}
		resetClientSigningKeyForTesting();
	});

	it("reads the manifest through the SDK's delegation, attestation and credential", async () => {
		authorizedDid = reader.did;
		const result = await gatedManifestFor({
			workId,
			readerUserId: localReaderId,
			resolveSession,
			clientId,
			didResolver,
		});
		if (result.status !== "ok") throw new Error(`refused: ${result.reason} ${result.detail ?? ""}`);
		expect(result.manifest.files[0]).toMatchObject({
			name: "nightjar.epub",
			bytes: 428_000,
		});
	});

	it("refuses a reader the managing app does not authorize", async () => {
		// The reader is entitled locally; the managing app names somebody else, so the denial
		// has to come from the authority's checkAccess rather than from the app's own gate.
		authorizedDid = outsider.did;
		const refused = await gatedManifestFor({
			workId,
			readerUserId: localReaderId,
			resolveSession,
			clientId,
			didResolver,
		});
		expect(refused.status).toBe("refused");
	});
});
