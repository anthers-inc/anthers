// SPDX-License-Identifier: Apache-2.0
/**
 * The alpha's space endpoints, read-only, for the one job that still needs them: moving a
 * hosted identity off the alpha node.
 *
 * 🚨 **This is a migration reader, not a client.** The app speaks the beta everywhere else;
 * this module exists because the beta client cannot read an alpha node's spaces, and the
 * operator move has to read the source before it can write the target. It has no write
 * methods, and it refuses to pretend the two schemes are the same: an alpha space is
 * `at://{authority}/space/{type}/{skey}`, a beta space is
 * `at:space/{authority}/{type}/{skey}`, and the move reports both.
 *
 * ⭐ **The policy is translated here, once.** The alpha's read/write policy pair and app
 * access become the beta's single policy: a managing-app space becomes `managedspace`, an
 * app space with members becomes `memberspace`, and the app's owner-only spaces become
 * `personalspace`. Doing the translation at the source is what lets the move, the backup and
 * the restore share one artifact shape.
 */
import type {
	SpaceBytes,
	SpaceCommit,
	SpaceMember,
	SpacePolicy,
	SpaceRecord,
} from "./atproto-space.js";
import { commitDigest, SpaceRequestError } from "./atproto-space.js";
import type { SpaceSession } from "./space-writer.js";

/** One alpha space, in the beta view's shape: the reference under `space`. */
export interface AlphaSpaceView {
	space: string;
}

/** The alpha `getSpace` answer, before translation. */
export interface AlphaSpaceDescription {
	uri: string;
	readPolicy: Record<string, unknown>;
	writePolicy: Record<string, unknown>;
	appAccess: Record<string, unknown>;
}

/** The parts of an alpha space address. */
export function parseAlphaSpace(uri: string): {
	authority: string;
	spaceType: string;
	skey: string;
} | null {
	if (!uri.startsWith("at://")) return null;
	const [authority, kind, spaceType, skey, ...rest] = uri.slice("at://".length).split("/");
	if (!authority || kind !== "space" || !spaceType || !skey || rest.length > 0) return null;
	return { authority, spaceType, skey };
}

/** The beta policy an alpha space becomes. */
export function betaPolicyForAlpha(input: {
	spaceType: string;
	skey: string;
	readPolicy: Record<string, unknown>;
	members: SpaceMember[];
}): SpacePolicy {
	const type = typeof input.readPolicy.$type === "string" ? input.readPolicy.$type : "";
	if (type.endsWith("managingAppPolicy")) {
		const managingApp = input.readPolicy.managingApp;
		if (typeof managingApp === "string" && managingApp) {
			return { $type: "com.atproto.managedspace.policy", managingApp };
		}
	}
	// The app's two owner-only spaces. The user space and the creator's own space are
	// personal; a gated Work's space is managed by the branch above.
	if (input.spaceType === "org.anthers.userSpace") {
		return { $type: "com.atproto.personalspace.policy" };
	}
	if (input.spaceType === "org.anthers.creatorSpace" && input.skey === "self") {
		return { $type: "com.atproto.personalspace.policy" };
	}
	// A public alpha space becomes a memberspace with public read and write, which is the
	// closest the beta's policy model gets.
	if (type.endsWith("publicPolicy")) {
		return {
			$type: "com.atproto.memberspace.policy",
			publicRead: true,
			publicWrite: true,
		};
	}
	// A member-list space with members keeps them; with none it is owner-only.
	if (input.members.length > 0) {
		return { $type: "com.atproto.memberspace.policy" };
	}
	return { $type: "com.atproto.personalspace.policy" };
}

export interface AlphaSpaceClientOptions {
	baseUrl: string;
	token?: string;
	fetch?: typeof fetch;
}

/**
 * The alpha read surface the move needs.
 *
 * The method names match the beta client's for the calls the artifact reader makes, so
 * `readSpaceArtifacts` takes either without a branch. `getSpace` answers the beta policy,
 * which is what the move creates with.
 */
export class AlphaSpaceClient {
	private readonly baseUrl: string;
	private readonly token: string | undefined;
	private readonly fetchImpl: typeof fetch;

	constructor(options: AlphaSpaceClientOptions) {
		this.baseUrl = options.baseUrl;
		this.token = options.token;
		this.fetchImpl = options.fetch ?? fetch;
	}

	async listSpaces(
		params: { spaceDid?: string; spaceType?: string; limit?: number; cursor?: string } = {},
	): Promise<{ spaces: AlphaSpaceView[]; cursor?: string }> {
		const answer = await this.get<{ spaces: Array<{ uri: string }>; cursor?: string }>(
			"com.atproto.space.listSpaces",
			{
				...(params.spaceDid ? { did: params.spaceDid } : {}),
				...(params.spaceType ? { spaceType: params.spaceType } : {}),
				...(params.limit ? { limit: String(params.limit) } : {}),
				...(params.cursor ? { cursor: params.cursor } : {}),
			},
		);
		return {
			spaces: answer.spaces.map((space) => ({ space: space.uri })),
			...(answer.cursor ? { cursor: answer.cursor } : {}),
		};
	}

	async getSpace(space: string): Promise<{ space: string; policy: SpacePolicy }> {
		const description = await this.get<AlphaSpaceDescription>("com.atproto.simplespace.getSpace", {
			space,
		});
		const parts = parseAlphaSpace(description.uri);
		if (!parts) throw new Error(`not an alpha space address: ${description.uri}`);
		const members = (await this.listMembers(space)).members;
		return {
			space: description.uri,
			policy: betaPolicyForAlpha({
				spaceType: parts.spaceType,
				skey: parts.skey,
				readPolicy: description.readPolicy,
				members,
			}),
		};
	}

	async listMembers(
		space: string,
		params: { limit?: number; cursor?: string } = {},
	): Promise<{ members: SpaceMember[]; cursor?: string }> {
		try {
			const answer = await this.get<{
				members: SpaceMember[];
				cursor?: string;
			}>("com.atproto.simplespace.listMembers", {
				space,
				...(params.limit ? { limit: String(params.limit) } : {}),
				...(params.cursor ? { cursor: params.cursor } : {}),
			});
			return {
				members: answer.members,
				...(answer.cursor ? { cursor: answer.cursor } : {}),
			};
		} catch (error) {
			// A personal space has no member list to answer, which is an empty list here.
			if (error instanceof SpaceRequestError && error.status === 400) return { members: [] };
			throw error;
		}
	}

	async listRecords(params: {
		space: string;
		repo: string;
		collection?: string;
		limit?: number;
		cursor?: string;
		excludeValues?: boolean;
	}): Promise<{ records: SpaceRecord[]; cursor?: string }> {
		const answer = await this.get<{
			records: Array<SpaceRecord & { uri?: string }>;
			cursor?: string;
		}>("com.atproto.space.listRecords", {
			space: params.space,
			repo: params.repo,
			...(params.collection ? { collection: params.collection } : {}),
			...(params.limit ? { limit: String(params.limit) } : {}),
			...(params.cursor ? { cursor: params.cursor } : {}),
			...(params.excludeValues ? { excludeValues: "true" } : {}),
		});
		return {
			records: answer.records.map((record) => ({
				...record,
				uri: record.uri ?? `${params.space}/${params.repo}/${record.collection}/${record.rkey}`,
			})),
			...(answer.cursor ? { cursor: answer.cursor } : {}),
		};
	}

	async getLatestCommit(input: { space: string; repo: string }): Promise<{ commit: SpaceCommit }> {
		const answer = await this.get<{ commit: SpaceCommit }>("com.atproto.space.getLatestCommit", {
			space: input.space,
			repo: input.repo,
		});
		return { commit: decodeCommit(answer.commit) };
	}

	async getRepo(input: { space: string; repo: string }): Promise<SpaceBytes> {
		return this.bytes("com.atproto.space.getRepo", {
			space: input.space,
			repo: input.repo,
		});
	}

	async listBlobs(params: {
		space: string;
		repo: string;
		limit?: number;
		cursor?: string;
	}): Promise<{ cids: string[]; cursor?: string }> {
		return this.get("com.atproto.space.listBlobs", {
			space: params.space,
			repo: params.repo,
			...(params.limit ? { limit: String(params.limit) } : {}),
			...(params.cursor ? { cursor: params.cursor } : {}),
		});
	}

	async getBlob(input: { space: string; repo: string; cid: string }): Promise<SpaceBytes> {
		return this.bytes("com.atproto.space.getBlob", {
			space: input.space,
			repo: input.repo,
			cid: input.cid,
		});
	}

	private async get<T>(method: string, params: Record<string, string>): Promise<T> {
		const url = new URL(`/xrpc/${method}`, this.baseUrl);
		for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
		const response = await this.fetchImpl(url, {
			headers: this.token ? { Authorization: `Bearer ${this.token}` } : {},
		});
		if (!response.ok) throw await this.errorFor(method, response);
		const text = await response.text();
		return (text ? JSON.parse(text) : {}) as T;
	}

	private async bytes(method: string, params: Record<string, string>): Promise<SpaceBytes> {
		const url = new URL(`/xrpc/${method}`, this.baseUrl);
		for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
		const response = await this.fetchImpl(url, {
			headers: this.token ? { Authorization: `Bearer ${this.token}` } : {},
		});
		if (!response.ok) throw await this.errorFor(method, response);
		const contentType = response.headers.get("content-type");
		const bytes = new Uint8Array(await response.arrayBuffer());
		return { bytes, contentType };
	}

	private async errorFor(method: string, response: Response): Promise<SpaceRequestError> {
		let detail: { error?: string; message?: string } = {};
		try {
			detail = (await response.json()) as typeof detail;
		} catch {
			// The status is the fact.
		}
		return new SpaceRequestError(method, response.status, detail.error, detail.message);
	}
}

/** A client for the source session, with the token the hosted route already resolved. */
export function alphaSpaceClientFor(
	session: SpaceSession,
	opts: { fetchImpl?: typeof fetch } = {},
): AlphaSpaceClient {
	return new AlphaSpaceClient({
		baseUrl: session.pdsUrl,
		token: session.token,
		fetch: opts.fetchImpl,
	});
}

/** Decode an alpha commit's `data` from the Lexicon bytes form. */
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

/** A commit digest for a report, from either side's decoded bytes. */
export function alphaCommitDigest(commit: SpaceCommit): string {
	return commitDigest(commit);
}
