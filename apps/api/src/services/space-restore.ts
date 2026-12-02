// SPDX-License-Identifier: Apache-2.0
/**
 * Restore a space from a logical backup: policy, blobs, records, members, in that order.
 *
 * 🚨 **The order is the contract.** A record that references a blob can only land after the
 * blob does, so the bytes go up first through `com.atproto.repo.uploadBlob` and the record is
 * replayed against the CID the upload returns. The member list goes last because a member
 * added before the records could read a space that is still being rebuilt.
 *
 * ⭐ **The restore checks three independent things, because each one is a different lie.** The
 * record's CID proves the bytes hashed to what the source wrote; the commit's data (the set
 * hash) proves the whole record set is the same set; the blob bytes read back prove the
 * content-addressed upload actually stored them. A drill that checked only the CIDs would pass
 * on a restore that lost the policy or the members, which is why the registry is its own
 * artifact and its own check.
 *
 * ⚠️ **A restore by default refuses to overwrite a live space.** `replace` is an explicit
 * decision because the destination may hold the only copy of something the backup does not:
 * a record written after the capture, a member added since. The drill is the one caller that
 * passes it, after deleting the space it just captured.
 */
import { isDeepStrictEqual } from "node:util";
import { commitDigest, type SpacePolicy, SpaceRequestError } from "./atproto-space.js";
import {
	type BackupBlobIndex,
	type BackupRecord,
	type BackupRegistry,
	type BackupStore,
	backupById,
	objectBackupStore,
} from "./space-backup.js";
import { hostedSpaceSession, type ResolveSpaceSession, spaceClientFor } from "./space-writer.js";
import { storage } from "./storage/index.js";

export interface RestoreOptions {
	store?: BackupStore;
	resolveSession?: ResolveSpaceSession;
	fetchImpl?: typeof fetch;
	/** Delete an existing space at the same address first. Never implied. */
	replace?: boolean;
}

export interface RestoreReport {
	spaceUri: string;
	replaced: boolean;
	records: {
		total: number;
		matched: number;
		mismatched: Array<{ collection: string; rkey: string; expected: string; actual: string }>;
	};
	blobs: { total: number; matched: number; missing: string[] };
	/**
	 * The storage keys the restored records point at. A creator's draft and a gated manifest
	 * name R2 keys rather than blobs, and the logical backup deliberately does not carry R2;
	 * this says whether the media layer still has them instead of assuming it does.
	 */
	files: { references: number; present: number; missing: string[] };
	members: { total: number; restored: number };
	policy: { matches: boolean };
	commit: { expected: string | null; actual: string | null; matches: boolean | null };
}

export type RestoreResult = { ok: true; report: RestoreReport } | { ok: false; reason: string };

/** Restore one capture by its manifest id. */
export async function restoreSpace(
	backupId: number,
	opts: RestoreOptions = {},
): Promise<RestoreResult> {
	const backup = await backupById(backupId);
	if (!backup) return { ok: false, reason: "no_backup" };
	if (backup.status === "failed") return { ok: false, reason: "backup_failed" };

	const store = opts.store ?? objectBackupStore;
	const registry = await readJson<BackupRegistry>(store, backup.registryKey);
	const records = await readJson<{ rev: string | null; records: BackupRecord[] }>(
		store,
		backup.recordsKey,
	);
	const blobs = backup.blobsKey ? await readJson<BackupBlobIndex>(store, backup.blobsKey) : {};

	const resolve = opts.resolveSession ?? hostedSpaceSession({ fetchImpl: opts.fetchImpl });
	const resolved = await resolve(backup.userId);
	if (!resolved.session) return { ok: false, reason: resolved.reason };
	const { session } = resolved;
	const client = spaceClientFor(session, { fetchImpl: opts.fetchImpl });
	const { spaceUri } = backup;

	// The address in the manifest is the one to recreate. A registry snapshot whose URI
	// disagrees with the manifest is a broken backup rather than a choice to make here.
	const skey = spaceUri.split("/").at(-1) ?? "self";
	const existing = await findSpace(client, session.did, registry.spaceType, spaceUri);
	if (existing && !opts.replace) return { ok: false, reason: "space_exists" };
	if (existing) await client.deleteSpace(spaceUri);

	const policy = policyFrom(registry);
	await client.createSpace({
		spaceType: registry.spaceType,
		skey,
		policy,
	});

	// 1. The bytes, through the normal repository route, at the CIDs the records reference.
	const missing: string[] = [];
	let blobsMatched = 0;
	const uploaded: Array<{ cid: string; bytes: Uint8Array }> = [];
	for (const [cid, meta] of Object.entries(blobs)) {
		const bytes = await store.get(`${backup.prefix}/blobs/${cid}`);
		if (!bytes) {
			missing.push(cid);
			continue;
		}
		const ref = await client.uploadBlob(bytes, meta.contentType);
		if (ref.ref.$link !== cid) {
			missing.push(cid);
			continue;
		}
		uploaded.push({ cid, bytes });
	}

	// 2. The records, at the keys the backup recorded, compared by the CID the write returns.
	const mismatched: RestoreReport["records"]["mismatched"] = [];
	for (const record of records.records) {
		const written = await client.putRecord({
			space: spaceUri,
			repo: session.did,
			collection: record.collection,
			rkey: record.rkey,
			record: record.value as Record<string, unknown>,
			validate: false,
		});
		if (written.cid !== record.cid) {
			mismatched.push({
				collection: record.collection,
				rkey: record.rkey,
				expected: record.cid,
				actual: written.cid,
			});
		}
	}

	// 3. The members, last, from the registry snapshot rather than from the STAR.
	let membersRestored = 0;
	for (const member of registry.members) {
		await client.putMember(spaceUri, {
			did: member.did,
			read: member.read,
			write: member.write,
		});
		membersRestored++;
	}

	// 4. The media the records point at. A `files[].key` is a storage pointer, not a blob, so
	// nothing in the capture carries its bytes; asking storage is the only way to know the
	// restored record still describes something a user can be served.
	const fileKeys = new Set<string>();
	for (const record of records.records) {
		const files = (record.value as { files?: unknown }).files;
		if (!Array.isArray(files)) continue;
		for (const file of files) {
			const key = (file as { key?: unknown } | null)?.key;
			if (typeof key === "string" && key) fileKeys.add(key);
		}
	}
	const missingFiles: string[] = [];
	let filesPresent = 0;
	for (const key of fileKeys) {
		// A browser build's key is a prefix; a single file's key is the object itself.
		const bytes = key.endsWith("/")
			? await storage.prefixSize(key).catch(() => 0)
			: await storage.size(key).catch(() => null);
		if (bytes !== null && bytes > 0) filesPresent++;
		else missingFiles.push(key);
	}

	// 5. Independent checks: the bytes that came back, the policy, and the whole set's digest.
	//
	// 🚨 **The CID the upload answered with is what the server says it stored, not proof it kept
	// the bytes.** The read-back runs after the records so the server has a record to resolve the
	// blob against, and a store that answers with the CID it was handed while writing something
	// else fails the restore here instead of passing it.
	for (const { cid, bytes } of uploaded) {
		const readBack = await client
			.getBlob({ space: spaceUri, repo: session.did, cid })
			.catch(() => null);
		if (!readBack || !sameBytes(readBack.bytes, bytes)) {
			missing.push(cid);
			continue;
		}
		blobsMatched++;
	}

	const description = await client.getSpace(spaceUri);
	const policyMatches = samePolicy(policy, description.policy);

	const commit = await client
		.getLatestCommit({ space: spaceUri, repo: session.did })
		.catch((error) => {
			if (error instanceof SpaceRequestError && error.error === "RepoNotFound") return null;
			throw error;
		});
	const expectedData = backup.commitData;
	const actualData = commit ? commitDigest(commit.commit) : null;

	return {
		ok: true,
		report: {
			spaceUri,
			replaced: !!existing,
			records: {
				total: records.records.length,
				matched: records.records.length - mismatched.length,
				mismatched,
			},
			blobs: { total: Object.keys(blobs).length, matched: blobsMatched, missing },
			files: {
				references: fileKeys.size,
				present: filesPresent,
				missing: missingFiles,
			},
			members: { total: registry.members.length, restored: membersRestored },
			policy: { matches: policyMatches },
			commit: {
				expected: expectedData,
				actual: actualData,
				matches: expectedData && actualData ? expectedData === actualData : null,
			},
		},
	};
}

async function readJson<T>(store: BackupStore, key: string): Promise<T> {
	const bytes = await store.get(key);
	if (!bytes) throw new Error(`backup object is missing: ${key}`);
	return JSON.parse(new TextDecoder().decode(bytes)) as T;
}

async function findSpace(
	client: ReturnType<typeof spaceClientFor>,
	did: string,
	spaceType: string,
	spaceUri: string,
): Promise<boolean> {
	const listed = await client.listSpaces({ spaceDid: did, spaceType });
	return listed.spaces.some((space) => space.space === spaceUri);
}

/**
 * The policy a capture was taken under.
 *
 * A capture from the alpha carries `readPolicy`, `writePolicy` and `appAccess`; one from the
 * beta carries `policy`. Both are readable so a restore is not the moment an old backup stops
 * being a backup.
 */
/**
 * Whether a policy read back is the policy the restore asked the server to keep.
 *
 * 🚨 **Comparing `$type` alone passes a restore that lost the managing app or the allow list**,
 * and those are the fields that decide who may read the space. The whole object is the claim, so
 * a policy that comes back with a different app or a different list is a mismatch even though
 * its type is right.
 */
export function samePolicy(expected: unknown, actual: unknown): boolean {
	return isDeepStrictEqual(expected, actual);
}

/** Byte equality for a blob the store answers with, compared without trusting its CID. */
function sameBytes(expected: Uint8Array, actual: Uint8Array): boolean {
	if (expected.length !== actual.length) return false;
	for (let i = 0; i < expected.length; i++) {
		if (expected[i] !== actual[i]) return false;
	}
	return true;
}

function policyFrom(registry: BackupRegistry): SpacePolicy {
	const beta = registry.policy as { $type?: string } | undefined;
	if (beta) return beta as SpacePolicy;
	const legacy = registry as unknown as {
		readPolicy?: { $type?: string; managingApp?: string };
	};
	if (legacy.readPolicy?.$type === "com.atproto.simplespace.defs#managingAppPolicy") {
		return {
			$type: "com.atproto.managedspace.policy",
			managingApp: legacy.readPolicy.managingApp,
		} as SpacePolicy;
	}
	return { $type: "com.atproto.personalspace.policy" };
}
