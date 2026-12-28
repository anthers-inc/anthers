// SPDX-License-Identifier: Apache-2.0
/**
 * The alpha source's two pure decisions: how a space reference is split, and what the beta
 * policy an alpha space becomes is.
 *
 * The reader itself is exercised against the real alpha server by the move rehearsal; this
 * holds the translation that every moved space depends on, including the app's three shapes
 * and the two generic ones.
 */
import { describe, expect, it } from "bun:test";
import { betaPolicyForAlpha, parseAlphaSpace } from "../services/atproto-space-alpha.js";

describe("parseAlphaSpace", () => {
	it("reads the authority, type and key out of an alpha reference", () => {
		expect(parseAlphaSpace("at://did:plc:creator/space/org.anthers.creatorSpace/42")).toEqual({
			authority: "did:plc:creator",
			spaceType: "org.anthers.creatorSpace",
			skey: "42",
		});
	});

	it("refuses the beta spelling and anything with an extra segment", () => {
		expect(parseAlphaSpace("at:space/did:plc:creator/org.anthers.creatorSpace/42")).toBeNull();
		expect(
			parseAlphaSpace("at://did:plc:creator/space/org.anthers.creatorSpace/42/extra"),
		).toBeNull();
		expect(parseAlphaSpace("https://example.com")).toBeNull();
	});
});

describe("betaPolicyForAlpha", () => {
	const managing = {
		$type: "com.atproto.simplespace.defs#managingAppPolicy",
		managingApp: "did:web:anthers.example#anthers",
	};
	const memberList = { $type: "com.atproto.simplespace.defs#memberListPolicy" };
	const publicPolicy = { $type: "com.atproto.simplespace.defs#publicPolicy" };
	const noMembers: Array<{ did: string; read: boolean; write: boolean }> = [];
	const member = { did: "did:plc:reader", read: true, write: false };

	it("turns a managing-app space into the beta's managedspace", () => {
		expect(
			betaPolicyForAlpha({
				spaceType: "org.anthers.creatorSpace",
				skey: "42",
				readPolicy: managing,
				members: noMembers,
			}),
		).toEqual({
			$type: "com.atproto.managedspace.policy",
			managingApp: "did:web:anthers.example#anthers",
		});
	});

	it("keeps the app's user space and creator space owner-only", () => {
		expect(
			betaPolicyForAlpha({
				spaceType: "org.anthers.userSpace",
				skey: "self",
				readPolicy: memberList,
				members: noMembers,
			}),
		).toEqual({ $type: "com.atproto.personalspace.policy" });
		expect(
			betaPolicyForAlpha({
				spaceType: "org.anthers.creatorSpace",
				skey: "self",
				readPolicy: memberList,
				members: noMembers,
			}),
		).toEqual({ $type: "com.atproto.personalspace.policy" });
	});

	it("keeps a member-list space with members a memberspace", () => {
		expect(
			betaPolicyForAlpha({
				spaceType: "com.example.forum",
				skey: "friends",
				readPolicy: memberList,
				members: [member],
			}),
		).toEqual({ $type: "com.atproto.memberspace.policy" });
	});

	it("turns a public space into a public memberspace", () => {
		expect(
			betaPolicyForAlpha({
				spaceType: "com.example.forum",
				skey: "public",
				readPolicy: publicPolicy,
				members: noMembers,
			}),
		).toEqual({
			$type: "com.atproto.memberspace.policy",
			publicRead: true,
			publicWrite: true,
		});
	});

	it("turns a member-list space with no members into a personal space", () => {
		expect(
			betaPolicyForAlpha({
				spaceType: "com.example.notes",
				skey: "mine",
				readPolicy: memberList,
				members: noMembers,
			}),
		).toEqual({ $type: "com.atproto.personalspace.policy" });
	});
});
