// SPDX-License-Identifier: Apache-2.0
/**
 * The space endpoints, on the protocol's own SDK.
 *
 * ⭐ **This is a thin adapter, not a second client.** `@atproto/lex-space` carries the beta's
 * `SpaceClient`, `SpaceReader` and `SpaceManager`, the three policy managers, and the
 * delegation, credential and attestation providers; this module turns the session the app
 * already holds into the `Agent` those classes want, and keeps the handful of calls the
 * services make in one place. The alpha's raw XRPC client is gone with the namespace it was
 * written against.
 *
 * ⚠️ **A space reference has two spellings while the migration is in flight.** The beta's
 * `SpaceRef` is `at:space/{authority}/{spaceType}/{skey}`; the alpha stored
 * `at://{authority}/space/{spaceType}/{skey}` in every row it wrote. {@link normalizeSpaceRef}
 * accepts both and the database migration rewrites the stored ones, so a row read during the
 * rollout still names a space.
 *
 * 🚨 **Only the authenticated account's own repo is written.** Every write goes to the session's
 * own repo in the space; another account's repo is read with a space credential, which is
 * `space-credential.ts`'s path and not this client's. A caller passing a foreign `repo` to a
 * write is refused here rather than left to the server to refuse.
 */
import { creatorSpaceType, userSpaceType } from "@anthers/shared/lexicons";
import {
	type AccountAgent,
	buildAgent,
	Client as LexClient,
	XrpcResponseError,
} from "@atproto/lex-client";
import { type Space, space as spaceSchema } from "@atproto/lex-schema";
import {
	listSpaces as listSpacesAction,
	MemberspacePolicyManager,
	SpaceClient as SdkSpaceClient,
	SpaceManager,
	type SpacePolicy,
	UnsupportedSpacePolicyError,
} from "@atproto/lex-space";
import { type DidString, type NsidString, SpaceRef } from "@atproto/syntax";

/** The policies a space can be governed by, as `getSpace` answers them. */
export type { SpacePolicy };

/** How a space decides who may read it, in the beta's one-policy shape. */
export type SpaceMember = {
	did: string;
	read: boolean;
	write: boolean;
};

/** One space in `listSpaces`; the beta's view carries its reference and current revisions. */
export interface SpaceView {
	space: string;
	repoRev?: string;
	data?: Uint8Array;
	spaceRev?: string;
	[extra: string]: unknown;
}

/** What `getSpace` returns: the space's reference and the policy governing it. */
export interface SpaceDescription {
	space: string;
	policy: SpacePolicy;
}

/** A commit in a space repo. */
export interface SpaceCommit {
	ver: number;
	repo: string;
	space: string;
	rev: string;
	/** The 32-byte LtHash digest of the record set, as the SDK decodes it. */
	data: Uint8Array;
	[extra: string]: unknown;
}

/** The digest's base64 string, which is the form the backup stores. */
export function commitDigest(commit: Pick<SpaceCommit, "data">): string {
	return Buffer.from(commit.data).toString("base64");
}

/** One operation in a space repo's oplog. `cid` is null for a delete. */
export interface SpaceRepoOp {
	collection: string;
	rkey: string;
	cid: string | null;
	rev?: string;
	prev?: string | null;
	value?: unknown;
	[extra: string]: unknown;
}

/** One record in a space. `value` is absent when the caller asked for metadata only. */
export interface SpaceRecord {
	uri?: string;
	collection?: string;
	rkey?: string;
	cid: string;
	value?: unknown;
	[extra: string]: unknown;
}

/** Bytes from `getRepo` or `getBlob`, with the response's content type. */
export interface SpaceBytes {
	bytes: Uint8Array;
	contentType: string | null;
}

/** The fields a write needs; `createRecord` may generate the record key. */
export interface SpaceRecordWrite {
	space: string;
	repo: string;
	collection: string;
	record: Record<string, unknown>;
	rkey?: string;
	validate?: boolean;
}

/** `putRecord` needs the key it is replacing or creating at. */
export interface SpaceRecordPut extends SpaceRecordWrite {
	rkey: string;
}

/** `getRecord` and the read-back identify a record by all four coordinates. */
export interface SpaceRecordKey {
	space: string;
	repo: string;
	collection: string;
	rkey: string;
}

/** The answer to a create or put. */
export interface SpaceWriteResult {
	uri: string;
	cid: string;
	validationStatus?: "valid" | "unknown";
}

/** What went wrong at the XRPC layer, with the server's error name when it gave one. */
export class SpaceRequestError extends Error {
	constructor(
		readonly method: string,
		readonly status: number,
		readonly error: string | undefined,
		message: string | undefined,
	) {
		super(
			`${method} failed with ${status}${error ? ` ${error}` : ""}${message ? `: ${message}` : ""}`,
		);
		this.name = "SpaceRequestError";
	}
}

/**
 * Whether a server simply has no space endpoints — a skip rather than a failure.
 *
 * The beta serves them on every reference PDS, but a creator-hosted node and a staging server
 * are not all on the reference release, so an enumerating caller still treats "this server has
 * no such method" as an ordinary empty answer.
 */
export function isUnsupportedSpaceServer(error: unknown): boolean {
	if (!(error instanceof SpaceRequestError)) return false;
	if (error.status === 404 || error.status === 501) return true;
	return (
		error.error === "MethodNotImplemented" ||
		error.error === "MethodNotFound" ||
		error.error === "UnknownMethod" ||
		error.error === "XRPCNotSupported"
	);
}

/** A blob reference, as `com.atproto.repo.uploadBlob` answers it. */
export interface SpaceBlobRef {
	$type: "blob";
	ref: { $link: string };
	mimeType: string;
	size: number;
}

export interface SpaceClientOptions {
	/** The PDS origin, such as `https://pds.example.com`. */
	baseUrl: string;
	/** The account the calls act as. A space call is always somebody's. */
	did?: string;
	/** The transport. Defaults to the process's `fetch`. */
	fetch?: SpaceFetch;
	/** A bearer token, when the caller holds one directly. Omit when `fetch` adds auth. */
	token?: string;
}

/** A fetch the adapter may call. The SDK's own fetch takes an absolute URL. */
export type SpaceFetch = (input: URL, init?: RequestInit) => Promise<Response>;

/**
 * Accept both spellings of a space reference.
 *
 * The alpha wrote `at://{did}/space/{type}/{skey}`; the beta's `SpaceRef` is
 * `at:space/{did}/{type}/{skey}`. Everything else is passed through for `SpaceRef.parse` to
 * refuse, so a malformed address is a named error rather than a silent reinterpretation.
 */
export function normalizeSpaceRef(value: string): string {
	if (value.startsWith("at:space/")) return value;
	if (!value.startsWith("at://")) return value;
	const [did, kind, spaceType, skey, ...rest] = value.slice("at://".length).split("/");
	if (!did || kind !== "space" || !spaceType || !skey || rest.length > 0) return value;
	return `at:space/${did}/${spaceType}/${skey}`;
}

/** The three coordinates a space reference carries, whichever spelling it arrived in. */
export function parseSpaceRef(value: string): {
	did: string;
	spaceType: string;
	skey: string;
} {
	const ref = SpaceRef.parse(normalizeSpaceRef(value));
	return {
		did: ref.spaceDid,
		spaceType: ref.spaceType,
		skey: ref.skey,
	};
}

/** The space type's schema, from the generated declarations when it is one of ours. */
function schemaFor(spaceType: string): Space {
	if (spaceType === "org.anthers.userSpace") return userSpaceType as unknown as Space;
	if (spaceType === "org.anthers.creatorSpace") return creatorSpaceType as unknown as Space;
	// A space of another app's type still has to be readable for a backup and a move. The
	// generic declaration validates its key as any record key and declares no collections,
	// which is exactly what an untyped read of somebody else's space needs.
	return spaceSchema("any", spaceType as NsidString, []);
}

/**
 * The space calls a session needs, on the beta's SDK.
 *
 * The client is stateful only in its cached SDK per space; the caller decides which account it
 * is acting as by the session it constructed this with. That keeps the same client usable from
 * a request handler, a worker, and a one-off staging smoke.
 */
export class SpaceClient {
	private readonly baseUrl: string;
	private readonly did: string | undefined;
	private readonly fetchImpl: SpaceFetch;
	private readonly token: string | undefined;
	private readonly opened = new Map<string, SdkSpaceClient>();

	constructor(options: SpaceClientOptions) {
		this.baseUrl = options.baseUrl;
		this.did = options.did;
		this.fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
		this.token = options.token;
	}

	/** The agent these calls act as. */
	private agent(): AccountAgent {
		if (!this.did) {
			throw new Error("a space call needs the account's DID");
		}
		return buildAgent({
			did: this.did as DidString,
			service: this.baseUrl,
			...(this.token ? { headers: { Authorization: `Bearer ${this.token}` } } : {}),
			fetch: ((input, init) => this.fetchImpl(new URL(input.toString()), init)) as typeof fetch,
		}) as AccountAgent;
	}

	/** The SDK's client at one space, opened lazily. */
	private clientFor(space: string): SdkSpaceClient {
		const ref = SpaceRef.parse(normalizeSpaceRef(space));
		const cached = this.opened.get(ref.toString());
		if (cached) return cached;
		const opened = SdkSpaceClient.openSpace(schemaFor(ref.spaceType), ref, {
			agent: this.agent(),
			fetch: ((input, init) => this.fetchImpl(new URL(input.toString()), init)) as typeof fetch,
		}) as SdkSpaceClient;
		this.opened.set(ref.toString(), opened);
		return opened;
	}

	/** The authority operations for one space, which the session must own. */
	private managerFor(space: string): SpaceManager {
		return new SpaceManager(this.agent(), SpaceRef.parse(normalizeSpaceRef(space)));
	}

	/** Create the space, owned by the authenticated account. */
	async createSpace(input: {
		spaceType: string;
		skey?: string;
		policy: SpacePolicy;
	}): Promise<{ space: string }> {
		const schema = schemaFor(input.spaceType);
		// A literal key is the space type's own (`literal:self`) and the server assigns it; a
		// declared key is ours to pass.
		const literal = typeof schema.key === "string" && schema.key.startsWith("literal:");
		const client = await this.wrap("com.atproto.space.createSpace", () =>
			SdkSpaceClient.createSpace(this.agent(), schema, {
				policy: input.policy,
				...(literal || !input.skey ? {} : { skey: input.skey as never }),
			} as never),
		);
		return { space: client.uri };
	}

	/** Read a space's reference and policy. */
	async getSpace(space: string): Promise<SpaceDescription> {
		const answer = await this.wrap("com.atproto.space.getSpace", () =>
			this.managerFor(space).getSpace(),
		);
		return { space: answer.space, policy: answer.policy };
	}

	/** Remove a space and everything in it. The restore drill's delete half. */
	async deleteSpace(space: string): Promise<Record<string, never>> {
		await this.wrap("com.atproto.space.deleteSpace", () => this.managerFor(space).deleteSpace());
		return {};
	}

	/** Replace a space's policy. A policy change discards the previous policy's state. */
	async updateSpace(space: string, policy: SpacePolicy): Promise<Record<string, never>> {
		await this.wrap("com.atproto.space.updateSpace", () =>
			this.managerFor(space).updateSpace(policy),
		);
		return {};
	}

	/** Add or update one member's read and write flags. */
	async putMember(space: string, member: SpaceMember): Promise<Record<string, never>> {
		const manager = await this.memberspace(space);
		if (!manager)
			throw new SpaceRequestError(
				"com.atproto.memberspace.putMembers",
				400,
				"PolicyMismatch",
				"the space has no member list",
			);
		await this.wrap("com.atproto.memberspace.putMembers", () =>
			manager.putMembers([
				{ did: member.did as DidString, read: member.read, write: member.write },
			]),
		);
		return {};
	}

	/** Remove one member. A DID that is not a member is ignored. */
	async removeMember(space: string, did: string): Promise<Record<string, never>> {
		const manager = await this.memberspace(space);
		if (!manager)
			throw new SpaceRequestError(
				"com.atproto.memberspace.removeMembers",
				400,
				"PolicyMismatch",
				"the space has no member list",
			);
		await this.wrap("com.atproto.memberspace.removeMembers", () =>
			manager.removeMembers([did as DidString]),
		);
		return {};
	}

	/** List a space's members; a space without a member list answers empty. */
	async listMembers(
		space: string,
		params: { limit?: number; cursor?: string } = {},
	): Promise<{ members: SpaceMember[]; cursor?: string }> {
		const manager = await this.memberspace(space);
		if (!manager) return { members: [] };
		const answer = await this.wrap("com.atproto.memberspace.listMembers", () =>
			manager.listMembers(params),
		);
		return {
			members: answer.members.map((member) => ({
				did: member.did,
				read: member.read,
				write: member.write,
			})),
			...(answer.cursor ? { cursor: answer.cursor } : {}),
		};
	}

	/** The memberspace manager, or null when the space is governed by another policy. */
	private async memberspace(space: string): Promise<MemberspacePolicyManager | null> {
		try {
			const manager = await this.managerFor(space).managePolicy({
				policies: [MemberspacePolicyManager],
			});
			return manager as MemberspacePolicyManager;
		} catch (error) {
			if (isPolicyMismatch(error)) return null;
			throw error;
		}
	}

	/**
	 * Upload bytes through the normal repository, which is the only upload route a space has.
	 *
	 * ⚠️ **The space namespace has no upload.** The bytes go to the account's ordinary blob
	 * store and a space record references the CID; `space.listBlobs` then enumerates it.
	 */
	async uploadBlob(bytes: Uint8Array, contentType: string): Promise<SpaceBlobRef> {
		// A fresh view over a plain ArrayBuffer: the bytes may arrive as a view on a shared or
		// over-sized buffer, which `Blob` and `BodyInit` refuse.
		const copy = new Uint8Array(bytes.byteLength);
		copy.set(bytes);
		const response = await this.agent().fetchHandler("/xrpc/com.atproto.repo.uploadBlob", {
			method: "POST",
			headers: { "Content-Type": contentType },
			body: new Blob([copy], { type: contentType }),
		});
		if (!response.ok) {
			throw await this.errorFor("com.atproto.repo.uploadBlob", response);
		}
		const body = (await response.json()) as { blob: SpaceBlobRef };
		return body.blob;
	}

	/** List spaces under an owner or a type, with the protocol's paging. */
	async listSpaces(
		params: { spaceType?: string; spaceDid?: string; limit?: number; cursor?: string } = {},
	): Promise<{ spaces: SpaceView[]; cursor?: string }> {
		const answer = await this.wrap("com.atproto.space.listSpaces", () =>
			listSpacesAction(new LexClient(this.agent()), {
				...(params.spaceType ? { spaceType: params.spaceType as NsidString } : {}),
				...(params.spaceDid ? { spaceDid: params.spaceDid as DidString } : {}),
				...(params.limit ? { limit: params.limit } : {}),
				...(params.cursor ? { cursor: params.cursor } : {}),
			}),
		);
		return answer as unknown as { spaces: SpaceView[]; cursor?: string };
	}

	/** Create a record at a generated or supplied key. */
	async createRecord(input: SpaceRecordWrite): Promise<SpaceWriteResult> {
		this.assertOwnRepo(input.repo);
		const record = withType(input.record, input.collection);
		const answer = await this.wrap("com.atproto.space.createRecord", () =>
			this.clientFor(input.space).createRecord(record as never, input.rkey, {
				validate: input.validate ?? false,
			}),
		);
		return { uri: answer.body.uri, cid: answer.body.cid };
	}

	/** Write a record at a known key, which is what an idempotent outbox needs. */
	async putRecord(input: SpaceRecordPut): Promise<SpaceWriteResult> {
		this.assertOwnRepo(input.repo);
		const record = withType(input.record, input.collection);
		const answer = await this.wrap("com.atproto.space.putRecord", () =>
			this.clientFor(input.space).putRecord(record as never, input.rkey, {
				validate: input.validate ?? false,
			}),
		);
		return { uri: answer.body.uri, cid: answer.body.cid };
	}

	/** Remove a record. */
	async deleteRecord(input: SpaceRecordKey): Promise<Record<string, never>> {
		this.assertOwnRepo(input.repo);
		await this.wrap("com.atproto.space.deleteRecord", () =>
			this.clientFor(input.space).deleteRecord(input.collection as NsidString, input.rkey),
		);
		return {};
	}

	/** Read one record, the read-back half of the outbox. */
	async getRecord(input: SpaceRecordKey): Promise<SpaceRecord & { value: unknown }> {
		const answer = await this.wrap("com.atproto.space.getRecord", () =>
			this.clientFor(input.space).getRecord(input.collection as NsidString, input.rkey, {
				...(input.repo !== this.did ? { repo: input.repo as DidString } : {}),
			}),
		);
		return answer.body as SpaceRecord & { value: unknown };
	}

	/** List records in a space repo, optionally one collection. */
	async listRecords(params: {
		space: string;
		repo: string;
		collection?: string;
		limit?: number;
		cursor?: string;
		excludeValues?: boolean;
	}): Promise<{ records: SpaceRecord[]; cursor?: string }> {
		const answer = await this.wrap("com.atproto.space.listRecords", () =>
			this.clientFor(params.space).listRecords({
				repo: params.repo as DidString,
				...(params.collection ? { collection: params.collection as NsidString } : {}),
				...(params.limit ? { limit: params.limit } : {}),
				...(params.cursor ? { cursor: params.cursor } : {}),
				...(params.excludeValues ? { excludeValues: params.excludeValues } : {}),
			}),
		);
		return answer.body as { records: SpaceRecord[]; cursor?: string };
	}

	/**
	 * The account's public repository as a CAR, which is the export's public half.
	 *
	 * ⚠️ **This is `sync.getRepo`, not a space call.** It lives here because it shares this
	 * client's base URL and credential, and because an export that read the public repository
	 * with a second client would be one more place for the two to disagree about the server.
	 */
	async getPublicRepo(did: string): Promise<SpaceBytes> {
		const response = await this.agent().fetchHandler(
			`/xrpc/com.atproto.sync.getRepo?did=${encodeURIComponent(did)}`,
			{},
		);
		if (!response.ok) throw await this.errorFor("com.atproto.sync.getRepo", response);
		const contentType = response.headers.get("content-type");
		const bytes = new Uint8Array(await response.arrayBuffer());
		return { bytes, contentType };
	}

	/**
	 * Download the space repo as a STAR archive.
	 *
	 * ⚠️ **This is the raw archive, not the SDK's parsed `Repo`.** `SpaceReader.getRepo` reads
	 * and verifies every record before answering, which is right for a syncer and wrong for a
	 * backup: the capture stores the STAR itself, and the restore replays the record list. The
	 * archive is fetched through the agent's own request handler so the session's credential
	 * still applies.
	 */
	async getRepo(input: { space: string; repo: string }): Promise<SpaceBytes> {
		return this.xrpcBytes("com.atproto.space.getRepo", {
			space: input.space,
			repo: input.repo,
		});
	}

	/**
	 * The repo's latest commit, which the read-back compares against.
	 *
	 * ⚠️ **Own-repo reads go over the session, not the space credential.** The SDK's commit
	 * and oplog reads always mint a credential and verify a MAC, which is what a syncer needs
	 * for *another* account's repo. The outbox reads back its own account's repo with that
	 * account's session over TLS, and the beta server answers it; routing the read-back through
	 * a delegation exchange would make every queued write depend on the authority's DID
	 * document and KEM key.
	 */
	async getLatestCommit(input: { space: string; repo: string }): Promise<{ commit: SpaceCommit }> {
		const answer = await this.xrpcJson<{ commit: SpaceCommit }>(
			"com.atproto.space.getLatestCommit",
			{ space: input.space, repo: input.repo },
		);
		return { commit: decodeCommit(answer.commit) };
	}

	/** The repo's oplog, which is the second half of the read-back's agreement. */
	async listRepoOps(params: {
		space: string;
		repo: string;
		since?: string;
		limit?: number;
		cursor?: string;
		excludeValues?: boolean;
	}): Promise<{ ops: SpaceRepoOp[]; commit?: SpaceCommit; cursor?: string }> {
		const answer = await this.xrpcJson<{
			ops: SpaceRepoOp[];
			commit?: SpaceCommit;
			cursor?: string;
		}>("com.atproto.space.listRepoOps", {
			space: params.space,
			repo: params.repo,
			since: params.since,
			limit: params.limit,
			cursor: params.cursor,
			excludeValues: params.excludeValues,
		});
		return {
			...answer,
			...(answer.commit ? { commit: decodeCommit(answer.commit) } : {}),
		};
	}

	/** List the CIDs of the blobs referenced by a space repo. */
	async listBlobs(params: {
		space: string;
		repo: string;
		limit?: number;
		cursor?: string;
	}): Promise<{ cids: string[]; cursor?: string }> {
		return this.xrpcJson("com.atproto.space.listBlobs", {
			space: params.space,
			repo: params.repo,
			limit: params.limit,
			cursor: params.cursor,
		});
	}

	/** Download one blob from a space repo. */
	async getBlob(input: { space: string; repo: string; cid: string }): Promise<SpaceBytes> {
		return this.xrpcBytes("com.atproto.space.getBlob", {
			space: input.space,
			repo: input.repo,
			cid: input.cid,
		});
	}

	/** One JSON XRPC call over the session's own agent. */
	private async xrpcJson<T>(
		method: string,
		params: Record<string, string | number | boolean | undefined>,
	): Promise<T> {
		const query = new URLSearchParams();
		for (const [key, value] of Object.entries(params)) {
			if (value !== undefined) query.set(key, String(value));
		}
		const suffix = query.size ? `?${query.toString()}` : "";
		const response = await this.agent().fetchHandler(`/xrpc/${method}${suffix}`, {});
		if (!response.ok) throw await this.errorFor(method, response);
		return (await response.json()) as T;
	}

	/** One binary XRPC call over the session's own agent. */
	private async xrpcBytes(
		method: string,
		params: Record<string, string | number | boolean | undefined>,
	): Promise<SpaceBytes> {
		const query = new URLSearchParams();
		for (const [key, value] of Object.entries(params)) {
			if (value !== undefined) query.set(key, String(value));
		}
		const response = await this.agent().fetchHandler(`/xrpc/${method}?${query.toString()}`, {});
		if (!response.ok) throw await this.errorFor(method, response);
		const contentType = response.headers.get("content-type");
		const bytes = new Uint8Array(await response.arrayBuffer());
		return { bytes, contentType };
	}

	private assertOwnRepo(repo: string): void {
		if (this.did && repo !== this.did) {
			throw new Error("a space write only targets the authenticated account's own repo");
		}
	}

	/**
	 * Run one SDK call and translate its XRPC refusal into the error the callers branch on.
	 *
	 * The SDK's error names are the server's; the outbox, the registry and the restore already
	 * switch on `SpaceAlreadyExists`, `RepoNotFound` and `RecordNotFound`, so the name is
	 * carried rather than flattened into a message.
	 */
	private async wrap<T>(method: string, run: () => Promise<T>): Promise<T> {
		try {
			return await run();
		} catch (error) {
			if (error instanceof XrpcResponseError) {
				throw new SpaceRequestError(
					method,
					error.status,
					typeof error.error === "string" ? error.error : undefined,
					error.message,
				);
			}
			throw error;
		}
	}

	private async errorFor(method: string, response: Response): Promise<SpaceRequestError> {
		let detail: { error?: string; message?: string } = {};
		try {
			detail = (await response.json()) as typeof detail;
		} catch {
			// Nothing to add; the status is the fact.
		}
		return new SpaceRequestError(method, response.status, detail.error, detail.message);
	}
}

/** A record's collection as its `$type`, which the typed SDK derives the collection from. */
function withType(record: Record<string, unknown>, collection: string): Record<string, unknown> {
	return record.$type === collection ? record : { ...record, $type: collection };
}

/** Whether an SDK refusal means the space is governed by another policy. */
function isPolicyMismatch(error: unknown): boolean {
	if (error instanceof UnsupportedSpacePolicyError) return true;
	if (error instanceof XrpcResponseError) return error.error === "PolicyMismatch";
	return false;
}

/** Decode a commit's `data` from the Lexicon bytes form into the bytes the backup compares. */
function decodeCommit(commit: SpaceCommit): SpaceCommit {
	const data = commit.data as unknown;
	if (data instanceof Uint8Array) return commit;
	const encoded =
		typeof data === "string"
			? data
			: data && typeof data === "object" && "$bytes" in data
				? String((data as { $bytes: unknown }).$bytes)
				: "";
	return { ...commit, data: new Uint8Array(Buffer.from(encoded, "base64")) };
}
