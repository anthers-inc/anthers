// SPDX-License-Identifier: Apache-2.0
/**
 * A PDS in memory, for driving the space outbox without a server.
 *
 * The real round trip is held by `scripts/atproto-space-smoke.ts` (a transport smoke against
 * the beta PDS) and by `space-staging.test.ts` when a staging PDS is pointed at. This fake
 * exists for the failures a real server will not produce on demand: a read-back that answers
 * the wrong CID, and a process that dies after the write landed and before the verification
 * finished. Those are the two paths the outbox exists for, and neither can be scheduled
 * against a healthy PDS.
 *
 * ⚠️ **It speaks the beta's shapes and nothing else.** A space reference is
 * `at:space/{did}/{type}/{skey}`, a record URI nests under it
 * (`at:space/{did}/{type}/{skey}/{author}/{collection}/{rkey}`), the policy is one union
 * rather than a read/write pair, and members are managed by `com.atproto.memberspace.*`. A
 * change to those shapes should break this file, which is the point of writing them down here.
 */

import { createHash } from "node:crypto";
import { createCid, RAW_DATA_CODEC, SHA256_HASH_CODE } from "@atproto/lex-data";

interface FakeSpace {
	space: string;
	ownerDid: string;
	spaceType: string;
	skey: string;
	policy: Record<string, unknown>;
}

interface FakeRecord {
	uri: string;
	cid: string;
	value: unknown;
	rev: string;
}

interface FakeOp {
	collection: string;
	rkey: string;
	cid: string | null;
	rev: string;
	value?: unknown;
}

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});
}

function fail(error: string, status = 400): Response {
	return json({ error, message: error }, status);
}

/** The policy `$type` of a space, and whether it carries a member list. */
function policyType(policy: Record<string, unknown> | undefined): string {
	return typeof policy?.$type === "string" ? policy.$type : "";
}

export class FakeSpacePds {
	readonly spaces = new Map<string, FakeSpace>();
	/** space reference → `collection/rkey` → record. */
	readonly records = new Map<string, Map<string, FakeRecord>>();
	/** space reference → operations, oldest first. */
	readonly ops = new Map<string, FakeOp[]>();
	/** space reference → DID → flags. */
	readonly members = new Map<string, Map<string, { read: boolean; write: boolean }>>();
	/** CID → bytes, across the account's ordinary repository blob store. */
	readonly blobs = new Map<string, { bytes: Uint8Array; contentType: string }>();
	/** space reference → blob CIDs its records reference. */
	readonly spaceBlobs = new Map<string, Set<string>>();

	/** Make the next N `getRecord` answers report a CID the write did not produce. */
	corruptReads = 0;
	/** Store the next N writes and then throw, as a worker killed mid-verification would. */
	throwAfterWrite = 0;

	private clock = 0;
	private cids = 0;

	readonly fetch = (async (input: URL | string, init?: RequestInit): Promise<Response> => {
		const url = new URL(input.toString());
		const method = url.pathname.replace(/^\/xrpc\//, "");
		// The one upload route carries raw bytes rather than JSON, and it is the only way a space
		// gets a blob: `com.atproto.repo.uploadBlob` on the account's ordinary repository.
		if (method === "com.atproto.repo.uploadBlob") {
			const contentType = new Headers(init?.headers).get("content-type") ?? "";
			const bytes = new Uint8Array(await new Response(init?.body).arrayBuffer());
			return this.handleUpload(bytes, contentType);
		}
		const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
		return this.handle(method, url, body);
	}) as typeof fetch;

	/** Every record the fake holds for a space and collection, for assertions. */
	recordsIn(spaceRef: string, collection: string): FakeRecord[] {
		const store = this.records.get(spaceRef);
		if (!store) return [];
		return [...store.entries()]
			.filter(([key]) => key.startsWith(`${collection}/`))
			.map(([, record]) => record);
	}

	private nextRev(): string {
		this.clock += 1;
		return String(this.clock).padStart(12, "0");
	}

	private nextCid(): string {
		this.cids += 1;
		return cidFor(new TextEncoder().encode(`fake-${this.cids}`));
	}

	private store(spaceRef: string): Map<string, FakeRecord> {
		let store = this.records.get(spaceRef);
		if (!store) {
			store = new Map();
			this.records.set(spaceRef, store);
		}
		return store;
	}

	private opLog(spaceRef: string): FakeOp[] {
		let log = this.ops.get(spaceRef);
		if (!log) {
			log = [];
			this.ops.set(spaceRef, log);
		}
		return log;
	}

	/** The set digest the commit carries: a function of every record CID, order-independent. */
	private setDigest(spaceRef: string): string {
		const cids = [...(this.records.get(spaceRef)?.values() ?? [])]
			.map((record) => record.cid)
			.sort()
			.join(",");
		return Buffer.from(cids).toString("base64");
	}

	private handle(method: string, url: URL, body: Record<string, unknown>): Response {
		const param = (key: string) => url.searchParams.get(key) ?? undefined;

		switch (method) {
			case "com.atproto.space.createSpace": {
				const spaceType = String(body.spaceType);
				const skey = String(body.skey ?? "self");
				// The caller's DID is implied by the token on the real server; the fake takes it
				// from the session a test installed, because that is the only identity it has.
				const owner = this.sessionDid;
				const space = `at:space/${owner}/${spaceType}/${skey}`;
				if (this.spaces.has(space)) return fail("SpaceAlreadyExists");
				this.spaces.set(space, {
					space,
					ownerDid: owner,
					spaceType,
					skey,
					policy: (body.policy as Record<string, unknown>) ?? {},
				});
				return json({ space });
			}

			case "com.atproto.space.getSpace": {
				const space = this.spaces.get(param("space") ?? "");
				if (!space) return fail("SpaceNotFound");
				return json({ space: space.space, policy: space.policy });
			}

			case "com.atproto.space.listSpaces": {
				const did = param("spaceDid");
				const spaceType = param("spaceType");
				const spaces = [...this.spaces.values()]
					.filter((space) => !did || space.ownerDid === did)
					.filter((space) => !spaceType || space.spaceType === spaceType)
					.map((space) => ({ space: space.space }));
				return json({ spaces });
			}

			case "com.atproto.memberspace.listMembers": {
				const space = this.spaces.get(param("space") ?? "");
				if (!space) return fail("SpaceNotFound");
				if (!policyType(space.policy).endsWith("memberspace.policy")) {
					return fail("PolicyMismatch");
				}
				return json({
					members: [...(this.members.get(space.space)?.entries() ?? [])].map(([did, flags]) => ({
						did,
						...flags,
					})),
				});
			}

			case "com.atproto.memberspace.putMembers": {
				const space = this.spaces.get(String(body.space));
				if (!space) return fail("SpaceNotFound");
				if (!policyType(space.policy).endsWith("memberspace.policy")) {
					return fail("PolicyMismatch");
				}
				let list = this.members.get(space.space);
				if (!list) {
					list = new Map();
					this.members.set(space.space, list);
				}
				for (const member of (body.members as Array<Record<string, unknown>>) ?? []) {
					list.set(String(member.did), {
						read: Boolean(member.read),
						write: Boolean(member.write),
					});
				}
				return json({});
			}

			case "com.atproto.memberspace.removeMembers": {
				const space = this.spaces.get(String(body.space));
				if (!space) return fail("SpaceNotFound");
				const list = this.members.get(space.space);
				for (const did of (body.dids as string[]) ?? []) list?.delete(did);
				return json({});
			}

			case "com.atproto.space.deleteSpace": {
				const space = String(body.space);
				if (!this.spaces.has(space)) return fail("SpaceNotFound");
				// The real `deleteSpace` takes the space's blobs with it; the drill depends on that
				// being true, because the backup must be the only copy afterwards.
				const referenced = this.spaceBlobs.get(space) ?? new Set<string>();
				for (const cid of referenced) {
					const usedElsewhere = [...this.spaceBlobs.entries()].some(
						([uri, cids]) => uri !== space && cids.has(cid),
					);
					if (!usedElsewhere) this.blobs.delete(cid);
				}
				this.spaces.delete(space);
				this.records.delete(space);
				this.ops.delete(space);
				this.members.delete(space);
				this.spaceBlobs.delete(space);
				return json({});
			}

			case "com.atproto.repo.uploadBlob": {
				return fail("uploadBlob must carry raw bytes", 400);
			}

			case "com.atproto.sync.getRepo": {
				// The public repository's CAR. Nothing in the app parses it; the export only has to
				// carry the bytes and name them.
				const payload = new TextEncoder().encode(JSON.stringify({ car: true, did: param("did") }));
				const copy = new Uint8Array(payload.byteLength);
				copy.set(payload);
				return new Response(new Blob([copy], { type: "application/vnd.ipld.car" }), {
					status: 200,
				});
			}

			case "com.atproto.space.getRepo": {
				const space = this.spaces.get(param("space") ?? "");
				if (!space) return fail("SpaceNotFound");
				if (!this.records.get(space.space)?.size) return fail("RepoNotFound");
				// The real answer is a STAR; nothing in the app parses it, so the fake's bytes only
				// have to be storable and non-empty. The drill checks the records and blobs instead.
				const payload = new TextEncoder().encode(
					JSON.stringify({
						star: true,
						space: space.space,
						records: this.records.get(space.space)?.size,
					}),
				);
				const copy = new Uint8Array(payload.byteLength);
				copy.set(payload);
				return new Response(new Blob([copy], { type: "application/vnd.ipld.car" }), {
					status: 200,
				});
			}

			case "com.atproto.space.listBlobs": {
				const space = this.spaces.get(param("space") ?? "");
				if (!space) return fail("SpaceNotFound");
				return json({ cids: [...(this.spaceBlobs.get(space.space) ?? [])] });
			}

			case "com.atproto.space.getBlob": {
				const space = this.spaces.get(param("space") ?? "");
				if (!space) return fail("SpaceNotFound");
				const blob = this.blobs.get(param("cid") ?? "");
				if (!blob || !this.spaceBlobs.get(space.space)?.has(param("cid") ?? "")) {
					return fail("BlobNotFound");
				}
				const copy = new Uint8Array(blob.bytes.byteLength);
				copy.set(blob.bytes);
				return new Response(new Blob([copy], { type: blob.contentType }), { status: 200 });
			}

			case "com.atproto.space.createRecord":
			case "com.atproto.space.putRecord": {
				const space = this.spaces.get(String(body.space));
				if (!space) return fail("SpaceNotFound");
				const collection = String(
					body.collection ?? (body.record as Record<string, unknown>)?.$type,
				);
				const rkey = String(body.rkey);
				const record = (body.record ?? body) as Record<string, unknown>;
				const cid = cidFor(new TextEncoder().encode(canonical(record)));
				const rev = this.nextRev();
				const uri = `${space.space}/${this.sessionDid}/${collection}/${rkey}`;
				const existing = this.store(space.space).get(`${collection}/${rkey}`);
				if (method === "com.atproto.space.createRecord" && existing) {
					return fail("RecordAlreadyExists");
				}
				this.store(space.space).set(`${collection}/${rkey}`, { uri, cid, value: record, rev });
				this.opLog(space.space).push({ collection, rkey, cid, rev, value: record });
				let referenced = this.spaceBlobs.get(space.space);
				if (!referenced) {
					referenced = new Set();
					this.spaceBlobs.set(space.space, referenced);
				}
				for (const blobCid of blobCidsIn(record)) referenced.add(blobCid);
				if (this.throwAfterWrite > 0) {
					this.throwAfterWrite -= 1;
					throw new Error("simulated kill after the write landed");
				}
				return json({ uri, cid });
			}

			case "com.atproto.space.deleteRecord": {
				const space = this.spaces.get(String(body.space));
				if (!space) return fail("SpaceNotFound");
				const collection = String(body.collection);
				const rkey = String(body.rkey);
				const existing = this.store(space.space).get(`${collection}/${rkey}`);
				if (!existing) return fail("RecordNotFound");
				this.store(space.space).delete(`${collection}/${rkey}`);
				this.opLog(space.space).push({ collection, rkey, cid: null, rev: this.nextRev() });
				return json({});
			}

			case "com.atproto.space.getRecord": {
				const space = this.spaces.get(param("space") ?? "");
				if (!space) return fail("SpaceNotFound");
				const key = `${param("collection")}/${param("rkey")}`;
				const record = this.store(space.space).get(key);
				if (!record) return fail("RecordNotFound");
				const cid = this.corruptReads > 0 ? this.nextCid() : record.cid;
				if (this.corruptReads > 0) this.corruptReads -= 1;
				return json({ uri: record.uri, cid, value: normalizeLinks(record.value) });
			}

			case "com.atproto.space.listRecords": {
				const space = this.spaces.get(param("space") ?? "");
				if (!space) return fail("SpaceNotFound");
				const collection = param("collection");
				const records = [...this.store(space.space).entries()]
					.filter(([key]) => !collection || key.startsWith(`${collection}/`))
					.map(([key, record]) => ({
						collection: key.split("/")[0],
						rkey: key.split("/")[1],
						cid: record.cid,
						value: normalizeLinks(record.value),
					}));
				return json({ records });
			}

			case "com.atproto.space.getLatestCommit": {
				const space = this.spaces.get(param("space") ?? "");
				if (!space) return fail("SpaceNotFound");
				// A space has no repo until something is written into it. The real beta answers
				// RepoNotFound here, and the outbox must treat that as "no previous commit".
				if (!this.records.get(space.space)?.size && !this.ops.get(space.space)?.length) {
					return fail("RepoNotFound");
				}
				return json({
					commit: {
						ver: 1,
						repo: this.sessionDid,
						space: space.space,
						rev: String(this.clock).padStart(12, "0"),
						// A set digest of the record CIDs, so a restore that lost or changed a record
						// produces a different digest. The real commit's `data` is an LtHash; the
						// property the restore checks is that it is a function of the whole set.
						data: { $bytes: this.setDigest(space.space) },
					},
				});
			}

			case "com.atproto.space.listRepoOps": {
				const space = this.spaces.get(param("space") ?? "");
				if (!space) return fail("SpaceNotFound");
				const since = param("since");
				const ops = this.opLog(space.space).filter((op) => !since || op.rev > since);
				return json({ ops });
			}

			default:
				return fail(`unknown method ${method}`, 404);
		}
	}

	/** The DID the fake treats as the authenticated caller. Set by a test's session. */
	sessionDid = "did:plc:fake";

	/** The ordinary-repository upload, which is how a space blob comes to exist. */
	private handleUpload(bytes: Uint8Array, contentType: string): Response {
		const cid = cidFor(bytes);
		this.blobs.set(cid, { bytes, contentType });
		return json({
			blob: {
				$type: "blob",
				ref: { $link: cid },
				mimeType: contentType,
				size: bytes.length,
			},
		});
	}
}

/** Present CID links the way a server's JSON does, so the SDK can decode the value. */
function normalizeLinks(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(normalizeLinks);
	if (!value || typeof value !== "object") return value;
	const record = value as Record<string, unknown>;
	const link = record["/"];
	if (typeof link === "string" && Object.keys(record).length === 1) return { $link: link };
	return Object.fromEntries(
		Object.entries(record).map(([key, entry]) => [key, normalizeLinks(entry)]),
	);
}

/** A stable JSON rendering: keys sorted, so a re-encode that reorders them is the same record. */
function canonical(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
	if (value && typeof value === "object") {
		const record = value as Record<string, unknown>;
		// A CID link reaches us as either `{$link}` or `{"/"}` depending on which layer encoded
		// it; the real server's CBOR has one form, so the fake hashes one form.
		const link = record.$link ?? record["/"];
		if (typeof link === "string" && Object.keys(record).length === 1) {
			return `{"$link":${JSON.stringify(link)}}`;
		}
		const keys = Object.keys(record).sort();
		return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
	}
	return JSON.stringify(value);
}

/** A stable CID for bytes, so a re-upload returns the same address the lab observed. */
function cidFor(bytes: Uint8Array): string {
	const digest = new Uint8Array(createHash("sha256").update(bytes).digest());
	return createCid(RAW_DATA_CODEC, SHA256_HASH_CODE, digest).toString();
}

/** Every `{$type: "blob", ref: {$link}}` in a record, wherever it is nested. */
function blobCidsIn(value: unknown): string[] {
	const found: string[] = [];
	const walk = (node: unknown): void => {
		if (Array.isArray(node)) {
			for (const entry of node) walk(entry);
			return;
		}
		if (!node || typeof node !== "object") return;
		const record = node as Record<string, unknown>;
		if (record.$type === "blob") {
			const ref = record.ref as { $link?: unknown; "/"?: unknown } | undefined;
			const link = ref?.$link ?? ref?.["/"];
			if (typeof link === "string") {
				found.push(link);
				return;
			}
		}
		for (const entry of Object.values(record)) walk(entry);
	};
	walk(value);
	return found;
}
