// SPDX-License-Identifier: Apache-2.0
/**
 * The space adapter, held to the beta's request and response shapes.
 *
 * The SDK owns the wire format now, so this file tests the seam rather than re-spelling every
 * Lexicon: the adapter opens the right SDK client, sends the session's credential, maps the
 * beta's `space`/`policy` answer into what the services read, and turns an XRPC refusal into
 * the error name the outbox and the registry branch on.
 */
import { describe, expect, it } from "bun:test";
import { SpaceClient, SpaceRequestError } from "../services/atproto-space.js";
import { FakeSpacePds } from "./space-fake.js";

const DID = "did:plc:abcdefghijklmnopqrstuvwx";
const BASE = "https://pds.example.com";
const SPACE = `at:space/${DID}/org.anthers.userSpace/self`;
const RECORD_SPACE = `at:space/${DID}/org.anthers.creatorSpace/self`;

function clientFor(pds: FakeSpacePds, token?: string): SpaceClient {
	return new SpaceClient({ baseUrl: BASE, did: DID, fetch: pds.fetch, token });
}

describe("SpaceClient", () => {
	it("creates a space with one policy and reads it back at the beta's address", async () => {
		const pds = new FakeSpacePds();
		pds.sessionDid = DID;
		const client = clientFor(pds, "access-jwt");

		const created = await client.createSpace({
			spaceType: "org.anthers.userSpace",
			skey: "self",
			policy: { $type: "com.atproto.personalspace.policy" },
		});
		expect(created).toEqual({ space: SPACE });
		expect(pds.spaces.get(SPACE)?.policy).toEqual({
			$type: "com.atproto.personalspace.policy",
		});

		await expect(client.getSpace(SPACE)).resolves.toEqual({
			space: SPACE,
			policy: { $type: "com.atproto.personalspace.policy" },
		});
	});

	it("writes at a known key and reads the record back at the same coordinates", async () => {
		const pds = new FakeSpacePds();
		pds.sessionDid = DID;
		const client = clientFor(pds);
		await client.createSpace({
			spaceType: "org.anthers.creatorSpace",
			skey: "self",
			policy: { $type: "com.atproto.personalspace.policy" },
		});

		const record = {
			$type: "org.anthers.libraryItem",
			subject: { kind: "work", id: 1 },
			hidden: false,
			sortOrder: 0,
			savedAt: "2026-10-22T00:00:00.000Z",
		};
		const written = await client.putRecord({
			space: RECORD_SPACE,
			repo: DID,
			collection: "org.anthers.libraryItem",
			rkey: "one",
			record,
		});
		expect(written.uri).toBe(`${RECORD_SPACE}/${DID}/org.anthers.libraryItem/one`);

		const read = await client.getRecord({
			space: RECORD_SPACE,
			repo: DID,
			collection: "org.anthers.libraryItem",
			rkey: "one",
		});
		expect(read.value).toEqual(record);
	});

	it("reads the commit and the oplog the read-back compares", async () => {
		const pds = new FakeSpacePds();
		pds.sessionDid = DID;
		const client = clientFor(pds);
		await client.createSpace({
			spaceType: "org.anthers.creatorSpace",
			skey: "self",
			policy: { $type: "com.atproto.personalspace.policy" },
		});
		await client.putRecord({
			space: RECORD_SPACE,
			repo: DID,
			collection: "org.anthers.libraryItem",
			rkey: "one",
			record: { $type: "org.anthers.libraryItem", savedAt: "2026-10-22T00:00:00.000Z" },
		});

		const commit = await client.getLatestCommit({ space: RECORD_SPACE, repo: DID });
		expect(commit.commit.rev).toBeString();
		expect(commit.commit.data).toBeInstanceOf(Uint8Array);

		const ops = await client.listRepoOps({ space: RECORD_SPACE, repo: DID, limit: 10 });
		expect(ops.ops[0]?.cid).toBeString();
	});

	it("lists spaces by authority and members only where a member list exists", async () => {
		const pds = new FakeSpacePds();
		pds.sessionDid = DID;
		const client = clientFor(pds);
		await client.createSpace({
			spaceType: "org.anthers.userSpace",
			skey: "self",
			policy: { $type: "com.atproto.personalspace.policy" },
		});

		await expect(client.listSpaces({ spaceDid: DID, limit: 50 })).resolves.toEqual({
			spaces: [{ space: SPACE }],
		});
		await expect(client.listMembers(SPACE)).resolves.toEqual({ members: [] });

		const membersSpace = `at:space/${DID}/org.anthers.creatorSpace/7`;
		await client.createSpace({
			spaceType: "org.anthers.creatorSpace",
			skey: "7",
			policy: { $type: "com.atproto.memberspace.policy" },
		});
		await client.putMember(membersSpace, { did: "did:plc:reader", read: true, write: false });
		await expect(client.listMembers(membersSpace)).resolves.toEqual({
			members: [{ did: "did:plc:reader", read: true, write: false }],
		});
	});

	it("lists records and blob CIDs for the projection and the backup", async () => {
		const pds = new FakeSpacePds();
		pds.sessionDid = DID;
		const client = clientFor(pds);
		await client.createSpace({
			spaceType: "org.anthers.creatorSpace",
			skey: "self",
			policy: { $type: "com.atproto.personalspace.policy" },
		});
		await client.putRecord({
			space: RECORD_SPACE,
			repo: DID,
			collection: "org.anthers.libraryItem",
			rkey: "one",
			record: { $type: "org.anthers.libraryItem", savedAt: "2026-10-22T00:00:00.000Z" },
		});

		const listed = await client.listRecords({
			space: RECORD_SPACE,
			repo: DID,
			collection: "org.anthers.libraryItem",
		});
		expect(listed.records).toHaveLength(1);
		await expect(client.listBlobs({ space: RECORD_SPACE, repo: DID })).resolves.toEqual({
			cids: [],
		});
	});

	it("returns repo and blob bytes with their content type", async () => {
		const pds = new FakeSpacePds();
		pds.sessionDid = DID;
		const client = clientFor(pds);
		await client.createSpace({
			spaceType: "org.anthers.creatorSpace",
			skey: "self",
			policy: { $type: "com.atproto.personalspace.policy" },
		});
		await client.putRecord({
			space: RECORD_SPACE,
			repo: DID,
			collection: "org.anthers.libraryItem",
			rkey: "one",
			record: { $type: "org.anthers.libraryItem", savedAt: "2026-10-22T00:00:00.000Z" },
		});

		const repo = await client.getRepo({ space: RECORD_SPACE, repo: DID });
		expect(repo.bytes.length).toBeGreaterThan(0);
		expect(repo.contentType).toBe("application/vnd.ipld.car");

		const uploaded = await client.uploadBlob(new Uint8Array([1, 2, 3]), "image/png");
		await client.putRecord({
			space: RECORD_SPACE,
			repo: DID,
			collection: "org.anthers.libraryItem",
			rkey: "two",
			record: {
				$type: "org.anthers.libraryItem",
				subject: { kind: "work", id: 2 },
				hidden: false,
				sortOrder: 0,
				savedAt: "2026-10-22T00:00:00.000Z",
				image: uploaded,
			},
		});
		const blob = await client.getBlob({
			space: RECORD_SPACE,
			repo: DID,
			cid: uploaded.ref.$link,
		});
		expect([...blob.bytes]).toEqual([1, 2, 3]);
	});

	it("surfaces the server's error name and status", async () => {
		const pds = new FakeSpacePds();
		pds.sessionDid = DID;
		const client = clientFor(pds);

		await expect(client.getSpace(SPACE)).rejects.toBeInstanceOf(SpaceRequestError);
		try {
			await client.getSpace(SPACE);
		} catch (error) {
			expect(error).toBeInstanceOf(SpaceRequestError);
			const spaceError = error as SpaceRequestError;
			expect(spaceError.method).toBe("com.atproto.space.getSpace");
			expect(spaceError.error).toBe("SpaceNotFound");
		}
	});

	it("sets no Authorization header when the fetch already authenticates", async () => {
		const pds = new FakeSpacePds();
		pds.sessionDid = DID;
		const seen: Array<string | null> = [];
		const client = new SpaceClient({
			baseUrl: BASE,
			did: DID,
			fetch: (url, init) => {
				seen.push(new Headers(init?.headers).get("authorization"));
				return pds.fetch(url, init);
			},
		});

		await expect(client.getSpace(SPACE)).rejects.toBeInstanceOf(SpaceRequestError);
		expect(seen[0]).toBeNull();
	});

	it("refuses a write aimed at another account's repo", async () => {
		const pds = new FakeSpacePds();
		const client = clientFor(pds);
		await expect(
			client.putRecord({
				space: SPACE,
				repo: "did:plc:somebody-else",
				collection: "org.anthers.libraryItem",
				rkey: "one",
				record: { $type: "org.anthers.libraryItem" },
			}),
		).rejects.toThrow("own repo");
	});

	it("deletes a record by its four coordinates", async () => {
		const pds = new FakeSpacePds();
		pds.sessionDid = DID;
		const client = clientFor(pds);
		await client.createSpace({
			spaceType: "org.anthers.creatorSpace",
			skey: "self",
			policy: { $type: "com.atproto.personalspace.policy" },
		});
		await client.putRecord({
			space: RECORD_SPACE,
			repo: DID,
			collection: "org.anthers.libraryItem",
			rkey: "one",
			record: { $type: "org.anthers.libraryItem", savedAt: "2026-10-22T00:00:00.000Z" },
		});

		await expect(
			client.deleteRecord({
				space: RECORD_SPACE,
				repo: DID,
				collection: "org.anthers.libraryItem",
				rkey: "one",
			}),
		).resolves.toEqual({});
		expect(pds.recordsIn(RECORD_SPACE, "org.anthers.libraryItem")).toHaveLength(0);
	});
});
