// SPDX-License-Identifier: Apache-2.0
/**
 * The operator move, rehearsed from an alpha node to a beta node.
 *
 * This is the drill the production cutover depends on: a real alpha PDS holds an account, a
 * space, a blob and a record; a fresh beta PDS is the target; one PLC knows both. The move
 * reads the source with the alpha client, writes the target with the beta client, and the
 * record and blob are read back at the target. A second case stops at the PLC step and proves
 * the alpha still serves.
 *
 * The test creates its own account on the alpha, so it can run again against the same pair.
 * Skipped unless the rehearsal names its servers:
 *
 *   MOVE_ALPHA_URL=http://localhost:3000 \
 *   MOVE_ALPHA_DB=~/.opencode/.tmp/spaces-beta-image/pds-move-alpha/account.sqlite \
 *   MOVE_BETA_URL=http://localhost:3001 MOVE_PLC_URL=http://localhost:2682 \
 *     bun test apps/api/src/__tests__/space-move-alpha-beta-staging.test.ts
 *
 * `MOVE_BETA_INVITE` names an invite code on the beta, for a target running with invites required
 * — which a production node does, so the drill should be run that way before a cutover.
 *
 * Nothing here touches the real network.
 */
import { describe, expect, it } from "bun:test";
import { db } from "@anthers/db/client";
import { hostedAccounts, users } from "@anthers/db/schema";
import { eq } from "drizzle-orm";
import { SpaceClient } from "../services/atproto-space.js";
import { sealedSessionValue, sessionForHostedAccount } from "../services/hosted-session-store.js";
import { moveAccount } from "../services/space-move.js";
import { createAccount } from "./account-fixture.js";
import { purgeAccountsCreatedHere } from "./cleanup.js";

purgeAccountsCreatedHere();

const ALPHA_URL = process.env.MOVE_ALPHA_URL ?? null;
const ALPHA_DB = process.env.MOVE_ALPHA_DB ?? null;
const BETA_URL = process.env.MOVE_BETA_URL ?? null;
const PLC_URL = process.env.MOVE_PLC_URL ?? null;
const BETA_INVITE = process.env.MOVE_BETA_INVITE ?? null;

const rehearsal = ALPHA_URL && ALPHA_DB && BETA_URL && PLC_URL ? describe : describe.skip;

interface AlphaFixture {
	did: string;
	token: string;
	refreshJwt: string;
	handle: string;
	space: string;
	blobCid: string;
	recordCid: string;
}

async function xrpc<T = Record<string, unknown>>(
	base: string,
	method: string,
	opts: { token?: string; body?: Record<string, unknown>; post?: boolean } = {},
): Promise<T> {
	const response = await fetch(new URL(`/xrpc/${method}`, base), {
		method: opts.body === undefined && !opts.post ? "GET" : "POST",
		headers: {
			...(opts.body === undefined ? {} : { "content-type": "application/json" }),
			...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
		},
		...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
	});
	const text = await response.text();
	if (!response.ok) throw new Error(`${method}: ${response.status} ${text}`);
	return (text ? JSON.parse(text) : {}) as T;
}

/** One disposable alpha account with a space, a blob and a record. */
async function alphaFixture(label: string): Promise<AlphaFixture> {
	const handle = `${label}-${crypto.randomUUID().slice(0, 6)}.spaces.test`;
	const created = await xrpc<{ did: string; accessJwt: string; refreshJwt: string }>(
		ALPHA_URL as string,
		"com.atproto.server.createAccount",
		{ body: { handle, email: `${handle}@example.com`, password: `move-${crypto.randomUUID()}` } },
	);
	const space = await xrpc<{ uri: string }>(
		ALPHA_URL as string,
		"com.atproto.simplespace.createSpace",
		{
			token: created.accessJwt,
			body: {
				spaceType: "org.anthers.userSpace",
				skey: "self",
				readPolicy: { $type: "com.atproto.simplespace.defs#memberListPolicy" },
				writePolicy: { $type: "com.atproto.simplespace.defs#memberListPolicy" },
				appAccess: { $type: "com.atproto.simplespace.defs#open" },
			},
		},
	);

	const bytes = new TextEncoder().encode("the moved bytes\n".repeat(3));
	const upload = await fetch(new URL("/xrpc/com.atproto.repo.uploadBlob", ALPHA_URL as string), {
		method: "POST",
		headers: { authorization: `Bearer ${created.accessJwt}`, "content-type": "text/plain" },
		body: bytes,
	});
	if (!upload.ok) throw new Error(`uploadBlob: ${upload.status} ${await upload.text()}`);
	const blob = (await upload.json()) as { blob: { ref: { $link: string } } };

	const written = await xrpc<{ uri: string; cid: string }>(
		ALPHA_URL as string,
		"com.atproto.space.putRecord",
		{
			token: created.accessJwt,
			body: {
				space: space.uri,
				repo: created.did,
				collection: "org.anthers.libraryItem",
				rkey: "work-1",
				validate: false,
				record: {
					$type: "org.anthers.libraryItem",
					subject: { kind: "work", id: 1 },
					hidden: false,
					sortOrder: 0,
					savedAt: "2026-12-01T00:00:00.000Z",
					image: {
						$type: "blob",
						ref: { $link: blob.blob.ref.$link },
						mimeType: "text/plain",
						size: bytes.length,
					},
				},
			},
		},
	);

	return {
		did: created.did,
		token: created.accessJwt,
		refreshJwt: created.refreshJwt,
		handle,
		space: space.uri,
		blobCid: blob.blob.ref.$link,
		recordCid: written.cid,
	};
}

/** The PLC email token the old PDS wrote, which a real operator receives by email. */
async function plcTokenFor(did: string): Promise<string> {
	const query = `select token from email_token where did = '${did}' and purpose = 'plc_operation' order by rowid desc limit 1;`;
	const result = Bun.spawnSync(["sqlite3", ALPHA_DB as string, query]);
	const token = result.stdout.toString().trim();
	if (!token) throw new Error("the alpha PDS has no PLC token for the account");
	return token;
}

rehearsal("the alpha-to-beta operator move", () => {
	it("moves the account, its public repo, its space, its blob and its record", async () => {
		const source = await alphaFixture("move");
		const account = await createAccount(`move-${Date.now().toString(36)}`);
		await db
			.update(users)
			.set({
				atprotoDid: source.did,
				atprotoPdsUrl: ALPHA_URL,
				atprotoHandle: source.handle,
			})
			.where(eq(users.id, account.userId));

		await xrpc(ALPHA_URL as string, "com.atproto.identity.requestPlcOperationSignature", {
			token: source.token,
			post: true,
		});
		const plcToken = await plcTokenFor(source.did);

		const password = `move-${crypto.randomUUID()}`;
		const result = await moveAccount(account.userId, {
			target: {
				pdsUrl: BETA_URL as string,
				...(BETA_INVITE ? { inviteCode: BETA_INVITE } : {}),
				email: `move-${Date.now().toString(36)}@example.com`,
				password,
				handle: source.handle,
			},
			plcToken,
			resolveSession: async () => ({
				session: { did: source.did, pdsUrl: ALPHA_URL as string, token: source.token },
			}),
			retire: false,
		});

		if (!result.ok)
			throw new Error(`move failed: ${result.reason} ${JSON.stringify(result.stages)}`);
		expect(result.report.spaces).toHaveLength(1);
		const [moved] = result.report.spaces;
		const targetSpace = `at:space/${source.did}/org.anthers.userSpace/self`;
		expect(moved?.spaceUri).toBe(targetSpace);
		expect(moved?.sourceSpaceUri).toBe(source.space);
		expect(moved?.recordsMatched).toBe(1);
		expect(moved?.blobs).toBe(1);
		expect(moved?.commitMatches).toBe(true);

		const session = await xrpc<{ accessJwt: string }>(
			BETA_URL as string,
			"com.atproto.server.createSession",
			{ body: { identifier: source.handle, password } },
		);
		const reader = new SpaceClient({
			baseUrl: BETA_URL as string,
			did: source.did,
			token: session.accessJwt,
		});
		const record = await reader.getRecord({
			space: targetSpace,
			repo: source.did,
			collection: "org.anthers.libraryItem",
			rkey: "work-1",
		});
		expect(record.cid).toBe(source.recordCid);
		expect((record.value as { hidden?: boolean }).hidden).toBe(false);

		const blobs = await reader.listBlobs({ space: targetSpace, repo: source.did });
		expect(blobs.cids).toContain(source.blobCid);

		const [row] = await db
			.select({ pds: users.atprotoPdsUrl })
			.from(users)
			.where(eq(users.id, account.userId))
			.limit(1);
		expect(row?.pds).toBe(BETA_URL);
	});

	it("leaves the alpha serving when the PLC step cannot be signed", async () => {
		const source = await alphaFixture("move-fail");
		const account = await createAccount(`move-fail-${Date.now().toString(36)}`);
		await db
			.update(users)
			.set({
				atprotoDid: source.did,
				atprotoPdsUrl: ALPHA_URL,
				atprotoHandle: source.handle,
			})
			.where(eq(users.id, account.userId));

		const result = await moveAccount(account.userId, {
			target: {
				pdsUrl: BETA_URL as string,
				...(BETA_INVITE ? { inviteCode: BETA_INVITE } : {}),
				email: `move-fail-${Date.now().toString(36)}@example.com`,
				password: `move-${crypto.randomUUID()}`,
				handle: source.handle,
			},
			plcToken: "not-a-plc-token",
			resolveSession: async () => ({
				session: { did: source.did, pdsUrl: ALPHA_URL as string, token: source.token },
			}),
			retire: false,
		});
		expect(result.ok).toBe(false);
		if (result.ok) throw new Error("the move should have refused");
		expect(result.stages.at(-1)?.name).toBe("move the DID");
		expect(result.stages.at(-1)?.ok).toBe(false);

		// The old copy still serves; nothing was deleted on a step that did not verify.
		const response = await fetch(
			new URL(
				`/xrpc/com.atproto.space.getRecord?space=${encodeURIComponent(source.space)}&repo=${source.did}&collection=org.anthers.libraryItem&rkey=work-1`,
				ALPHA_URL as string,
			),
			{ headers: { authorization: `Bearer ${source.token}` } },
		);
		expect(response.status).toBe(200);
		const record = (await response.json()) as { value?: { hidden?: boolean } };
		expect(record.value?.hidden).toBe(false);
	});

	it("retires the old account only after the new copy is verified", async () => {
		const saved = {
			pds: process.env.HOSTED_PDS_URL,
			key: process.env.HOSTED_ACCOUNT_KEY,
		};
		process.env.HOSTED_PDS_URL = ALPHA_URL as string;
		process.env.HOSTED_ACCOUNT_KEY = Buffer.from(
			crypto.getRandomValues(new Uint8Array(32)),
		).toString("hex");
		try {
			const source = await alphaFixture("rt");
			const account = await createAccount(`move-retire-${Date.now().toString(36)}`);
			await db
				.update(users)
				.set({
					atprotoDid: source.did,
					atprotoPdsUrl: ALPHA_URL,
					atprotoHandle: source.handle,
				})
				.where(eq(users.id, account.userId));
			await db.insert(hostedAccounts).values({
				did: source.did,
				userId: account.userId,
				handle: source.handle,
				sealedSession: sealedSessionValue({
					accessJwt: source.token,
					refreshJwt: source.refreshJwt,
				}),
			});

			await xrpc(ALPHA_URL as string, "com.atproto.identity.requestPlcOperationSignature", {
				token: source.token,
				post: true,
			});
			const plcToken = await plcTokenFor(source.did);
			const password = `move-${crypto.randomUUID()}`;
			const result = await moveAccount(account.userId, {
				target: {
					pdsUrl: BETA_URL as string,
					...(BETA_INVITE ? { inviteCode: BETA_INVITE } : {}),
					email: `move-retire-${Date.now().toString(36)}@example.com`,
					password,
					handle: source.handle,
				},
				plcToken,
				resolveSession: async () => ({
					session: { did: source.did, pdsUrl: ALPHA_URL as string, token: source.token },
				}),
				retire: true,
			});
			if (!result.ok)
				throw new Error(`move failed: ${result.reason} ${JSON.stringify(result.stages)}`);
			expect(result.report.retired).toBe("released");

			// The row is the TARGET's session now: the old one was released and the move
			// recorded the credential the new node answered with. Without it the account is
			// live but unhosted, and every write is refused.
			const [row] = await db
				.select({
					did: hostedAccounts.did,
					handle: hostedAccounts.handle,
					sealedSession: hostedAccounts.sealedSession,
				})
				.from(hostedAccounts)
				.where(eq(hostedAccounts.did, source.did));
			expect(row?.did).toBe(source.did);
			expect(row?.handle).toBe(source.handle);
			expect(row?.sealedSession).toBeTruthy();
			const opened = await sessionForHostedAccount(source.did);
			expect(opened.token).toBeString();
			await db.delete(hostedAccounts).where(eq(hostedAccounts.did, source.did));

			// The alpha account is emptied and deactivated; its session cannot reach it.
			const described = await fetch(
				new URL(
					`/xrpc/com.atproto.repo.describeRepo?repo=${encodeURIComponent(source.did)}`,
					ALPHA_URL as string,
				),
			);
			const body = (await described.json()) as { deactivated?: boolean; error?: string };
			expect(described.ok && body.deactivated !== true).toBe(false);

			// The account is deactivated, not deleted: its public repo and credential are gone
			// from the hub, but the space data stays in the actor store until the host itself is
			// retired. That is the cutover's step, not a per-identity move's.
		} finally {
			if (saved.pds === undefined) delete process.env.HOSTED_PDS_URL;
			else process.env.HOSTED_PDS_URL = saved.pds;
			if (saved.key === undefined) delete process.env.HOSTED_ACCOUNT_KEY;
			else process.env.HOSTED_ACCOUNT_KEY = saved.key;
		}
	});

	it("keeps the target's session when the old node refuses to retire", async () => {
		const saved = {
			pds: process.env.HOSTED_PDS_URL,
			key: process.env.HOSTED_ACCOUNT_KEY,
		};
		process.env.HOSTED_PDS_URL = ALPHA_URL as string;
		process.env.HOSTED_ACCOUNT_KEY = Buffer.from(
			crypto.getRandomValues(new Uint8Array(32)),
		).toString("hex");
		try {
			const source = await alphaFixture("df");
			const account = await createAccount(`move-defer-${Date.now().toString(36)}`);
			await db
				.update(users)
				.set({
					atprotoDid: source.did,
					atprotoPdsUrl: ALPHA_URL,
					atprotoHandle: source.handle,
				})
				.where(eq(users.id, account.userId));
			const inserted = await db
				.insert(hostedAccounts)
				.values({
					did: source.did,
					userId: account.userId,
					handle: source.handle,
					sealedSession: sealedSessionValue({
						accessJwt: source.token,
						refreshJwt: source.refreshJwt,
					}),
				})
				.returning({ sealedSession: hostedAccounts.sealedSession });

			await xrpc(ALPHA_URL as string, "com.atproto.identity.requestPlcOperationSignature", {
				token: source.token,
				post: true,
			});
			const plcToken = await plcTokenFor(source.did);

			// The old node refuses the one call retirement makes.
			const refusingFetch = (async (
				input: Parameters<typeof fetch>[0],
				init?: Parameters<typeof fetch>[1],
			) => {
				const url = new URL(input.toString());
				if (
					url.origin === (ALPHA_URL as string) &&
					url.pathname.endsWith("/com.atproto.server.deactivateAccount")
				) {
					return new Response(JSON.stringify({ error: "InternalServerError" }), {
						status: 500,
						headers: { "content-type": "application/json" },
					});
				}
				return fetch(input, init);
			}) as unknown as typeof fetch;

			const result = await moveAccount(account.userId, {
				target: {
					pdsUrl: BETA_URL as string,
					...(BETA_INVITE ? { inviteCode: BETA_INVITE } : {}),
					email: `move-defer-${Date.now().toString(36)}@example.com`,
					password: `move-${crypto.randomUUID()}`,
					handle: source.handle,
				},
				plcToken,
				resolveSession: async () => ({
					session: { did: source.did, pdsUrl: ALPHA_URL as string, token: source.token },
				}),
				retire: true,
				fetchImpl: refusingFetch,
			});
			if (!result.ok)
				throw new Error(`move failed: ${result.reason} ${JSON.stringify(result.stages)}`);
			expect(result.report.retired).toBe("deferred");
			expect(result.report.retirementDetail).toContain("deactivateAccount");

			// The row stays — the old node was not dealt with — but its credential is the
			// target's, because every write through the old one would be refused.
			const [row] = await db
				.select({
					did: hostedAccounts.did,
					sealedSession: hostedAccounts.sealedSession,
				})
				.from(hostedAccounts)
				.where(eq(hostedAccounts.did, source.did));
			expect(row?.did).toBe(source.did);
			expect(row?.sealedSession).toBeTruthy();
			// 🚨 **The row was rewritten.** Both lab nodes share one JWT secret and answer on the
			// same host, so a target token issued in the same second is byte-identical to the
			// source's and comparing them proves nothing. A row the move never touched is still
			// byte-identical, because sealing draws a fresh IV every time.
			expect(row?.sealedSession).not.toBe(inserted[0]?.sealedSession);
			const opened = await sessionForHostedAccount(source.did);
			expect(opened.token).toBeString();
			await db.delete(hostedAccounts).where(eq(hostedAccounts.did, source.did));

			// The old copy still answers: a retirement that failed retired nothing.
			const described = await fetch(
				new URL(
					`/xrpc/com.atproto.repo.describeRepo?repo=${encodeURIComponent(source.did)}`,
					ALPHA_URL as string,
				),
			);
			expect(described.ok).toBe(true);
		} finally {
			if (saved.pds === undefined) delete process.env.HOSTED_PDS_URL;
			else process.env.HOSTED_PDS_URL = saved.pds;
			if (saved.key === undefined) delete process.env.HOSTED_ACCOUNT_KEY;
			else process.env.HOSTED_ACCOUNT_KEY = saved.key;
		}
	});

	it("leaves the alpha serving when the target fails after the DID moved, and rolls the DID back", async () => {
		const source = await alphaFixture("pd");
		const account = await createAccount(`move-postdid-${Date.now().toString(36)}`);
		await db
			.update(users)
			.set({
				atprotoDid: source.did,
				atprotoPdsUrl: ALPHA_URL,
				atprotoHandle: source.handle,
			})
			.where(eq(users.id, account.userId));

		await xrpc(ALPHA_URL as string, "com.atproto.identity.requestPlcOperationSignature", {
			token: source.token,
			post: true,
		});
		const plcToken = await plcTokenFor(source.did);

		// Fail the target's first space write, after the DID step has succeeded.
		const failingFetch = (async (
			input: Parameters<typeof fetch>[0],
			init?: Parameters<typeof fetch>[1],
		) => {
			const url = new URL(input.toString());
			if (
				url.origin === (BETA_URL as string) &&
				url.pathname.endsWith("/com.atproto.space.createSpace")
			) {
				return new Response(JSON.stringify({ error: "InternalServerError", message: "injected" }), {
					status: 500,
					headers: { "content-type": "application/json" },
				});
			}
			return fetch(input, init);
		}) as unknown as typeof fetch;

		const result = await moveAccount(account.userId, {
			target: {
				pdsUrl: BETA_URL as string,
				...(BETA_INVITE ? { inviteCode: BETA_INVITE } : {}),
				email: `move-postdid-${Date.now().toString(36)}@example.com`,
				password: `move-${crypto.randomUUID()}`,
				handle: source.handle,
			},
			plcToken,
			resolveSession: async () => ({
				session: { did: source.did, pdsUrl: ALPHA_URL as string, token: source.token },
			}),
			retire: false,
			fetchImpl: failingFetch,
		});
		expect(result.ok).toBe(false);
		if (result.ok) throw new Error("the move should have failed at the spaces");
		expect(result.stages.at(-1)?.name).toBe("move the spaces");

		// The old copy still holds everything.
		const alphaRead = await fetch(
			new URL(
				`/xrpc/com.atproto.space.getRecord?space=${encodeURIComponent(source.space)}&repo=${source.did}&collection=org.anthers.libraryItem&rkey=work-1`,
				ALPHA_URL as string,
			),
			{ headers: { authorization: `Bearer ${source.token}` } },
		);
		expect(alphaRead.status).toBe(200);

		// The DID points at the target, which is the state a rollback has to undo.
		const atTarget = await pdsEndpointInPlc(source.did);
		expect(atTarget).toBe(BETA_URL);

		// Roll the DID back to the alpha and read the record from it again.
		await xrpc(ALPHA_URL as string, "com.atproto.identity.requestPlcOperationSignature", {
			token: source.token,
			post: true,
		});
		const rollbackToken = await plcTokenFor(source.did);
		const recommended = await xrpc<Record<string, unknown>>(
			ALPHA_URL as string,
			"com.atproto.identity.getRecommendedDidCredentials",
			{ token: source.token },
		);
		const signed = await xrpc<{ operation: unknown }>(
			ALPHA_URL as string,
			"com.atproto.identity.signPlcOperation",
			{ token: source.token, body: { ...recommended, token: rollbackToken } },
		);
		await xrpc(ALPHA_URL as string, "com.atproto.identity.submitPlcOperation", {
			token: source.token,
			body: { operation: signed.operation },
		});
		await xrpc(ALPHA_URL as string, "com.atproto.server.activateAccount", {
			token: source.token,
			post: true,
		}).catch(() => undefined);

		expect(await pdsEndpointInPlc(source.did)).toBe(ALPHA_URL);
		const afterRollback = await fetch(
			new URL(
				`/xrpc/com.atproto.space.getRecord?space=${encodeURIComponent(source.space)}&repo=${source.did}&collection=org.anthers.libraryItem&rkey=work-1`,
				ALPHA_URL as string,
			),
			{ headers: { authorization: `Bearer ${source.token}` } },
		);
		expect(afterRollback.status).toBe(200);
	});
});

/** The PDS endpoint the directory currently names for a DID. */
async function pdsEndpointInPlc(did: string): Promise<string | null> {
	const response = await fetch(`${PLC_URL}/${encodeURIComponent(did)}`);
	if (!response.ok) return null;
	const document = (await response.json()) as {
		service?: Array<{ id?: string; type?: string; serviceEndpoint?: string }>;
	};
	const service = document.service?.find(
		(candidate) =>
			candidate.id === "#atproto_pds" || candidate.type === "AtprotoPersonalDataServer",
	);
	return service?.serviceEndpoint?.replace(/\/+$/, "") ?? null;
}
