// SPDX-License-Identifier: Apache-2.0
/**
 * The creator page layout write and read paths: the default a fresh account serves, the
 * full round trip through the public profile and both private serializers, and the strict
 * schema refusing a preset-shaped payload with anything executable, malformed or missing a
 * mandatory block in it.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
	addProfileBlock,
	createProfileBlock,
	defaultProfileLayout,
	PROFILE_MANDATORY_BLOCK_TYPES,
	type ProfileLayoutDocument,
} from "@anthers/shared/profile-layout";
import app from "../index";
import { createAccount } from "./account-fixture";
import { purgeAccountsCreatedHere } from "./cleanup";

purgeAccountsCreatedHere();

const testFetch = app.fetch;
const ORIGIN = "http://localhost:3000";

function req(path: string, options?: RequestInit) {
	return testFetch(new Request(`http://localhost${path}`, options));
}

const RUN = `profilelayout${Date.now().toString(36)}`;
let cookie = "";
let handle = "";

beforeAll(async () => {
	const account = await createAccount(RUN);
	cookie = account.cookie;
	handle = account.handle;
});

afterAll(() => {
	purgeAccountsCreatedHere();
});

function patchMe(body: unknown) {
	return req("/api/accounts/me", {
		method: "PATCH",
		headers: { "Content-Type": "application/json", Origin: ORIGIN, Cookie: cookie },
		body: JSON.stringify(body),
	});
}

async function privateUser() {
	return (await (await req("/api/accounts/me", { headers: { Cookie: cookie } })).json()).user;
}

async function publicUser(withCookie = false) {
	const res = await req(`/api/accounts/users/${handle}`, {
		headers: withCookie ? { Cookie: cookie } : undefined,
	});
	expect(res.status).toBe(200);
	return (await res.json()).user;
}

const mandatoryBlocks = () =>
	defaultProfileLayout().blocks.filter((block) =>
		(PROFILE_MANDATORY_BLOCK_TYPES as readonly string[]).includes(block.type),
	);

describe("a creator page layout", () => {
	it("starts as the default layout with its mandatory blocks on every serializer", async () => {
		const me = await privateUser();
		expect(me.profileLayout).toEqual(defaultProfileLayout());

		const auth = await (await req("/api/auth/me", { headers: { Cookie: cookie } })).json();
		expect(auth.user.profileLayout).toEqual(defaultProfileLayout());

		const profile = await publicUser();
		expect(profile.profileLayout).toEqual(defaultProfileLayout());
	});

	it("persists a whole custom layout and serves it to the owner and to a visitor", async () => {
		let layout: ProfileLayoutDocument = defaultProfileLayout();
		layout = addProfileBlock(layout, createProfileBlock("badges", "badges-1"));
		layout = addProfileBlock(
			layout,
			createProfileBlock("media", "media-1", {
				workId: 42,
				autoplay: false,
				loop: true,
				span: 8,
				height: 9,
			}),
		);
		layout = addProfileBlock(layout, createProfileBlock("work", "work-1", { workId: 7 }));

		const res = await patchMe({ profileLayout: layout });
		expect(res.status).toBe(200);
		const body = (await res.json()).user;
		expect(body.profileLayout).toEqual(layout);

		expect((await privateUser()).profileLayout).toEqual(layout);
		expect((await publicUser()).profileLayout).toEqual(layout);
		expect((await publicUser(true)).profileLayout).toEqual(layout);
	});

	it("leaves the stored layout alone when a PATCH does not mention it", async () => {
		const before = (await privateUser()).profileLayout;
		expect((await patchMe({ bio: "Still building this page." })).status).toBe(200);
		expect((await privateUser()).profileLayout).toEqual(before);
	});

	it("refuses a layout that is not shaped like the shared schema", async () => {
		const mandatory = mandatoryBlocks();
		const bad: unknown[] = [
			{ ...defaultProfileLayout(), version: 2 },
			{ ...defaultProfileLayout(), theme: "dark" },
			{
				...defaultProfileLayout(),
				blocks: [
					...mandatory,
					{ id: "x", type: "iframe", span: 6, height: 4, src: "https://example.com" },
				],
			},
			{
				...defaultProfileLayout(),
				blocks: [
					...mandatory,
					{ id: "x", type: "badges", span: 6, height: 4 },
					{ id: "x", type: "credits", span: 6, height: 4 },
				],
			},
			{
				...defaultProfileLayout(),
				blocks: [...mandatory, { id: "x", type: "content", span: 99, height: 4, source: "all" }],
			},
			{
				...defaultProfileLayout(),
				blocks: [
					...mandatory,
					{ id: "x", type: "content", span: 6, height: 4, source: "<script>" },
				],
			},
			{
				...defaultProfileLayout(),
				blocks: [
					...mandatory,
					{
						id: "m",
						type: "media",
						span: 6,
						height: 7,
						workId: 1,
						autoplay: "yes",
						loop: true,
					},
				],
			},
			{
				...defaultProfileLayout(),
				blocks: Array.from({ length: 25 }, (_, i) => ({
					id: `b${i}`,
					type: "credits",
					span: 6,
					height: 4,
				})),
			},
		];
		const kept = (await privateUser()).profileLayout;
		for (const layout of bad) {
			const res = await patchMe({ profileLayout: layout });
			expect(res.status, `accepted ${JSON.stringify(layout).slice(0, 80)}`).toBe(400);
		}
		expect((await privateUser()).profileLayout).toEqual(kept);
	});

	it("requires exactly one header, avatar and identity block", async () => {
		const kept = (await privateUser()).profileLayout;
		for (const type of PROFILE_MANDATORY_BLOCK_TYPES) {
			const missing = mandatoryBlocks().filter((block) => block.type !== type);
			const missingRes = await patchMe({ profileLayout: { version: 1, blocks: missing } });
			expect(missingRes.status, `accepted a layout missing ${type}`).toBe(400);

			const duplicated = [...mandatoryBlocks(), createProfileBlock(type, `${type}-two`)];
			const duplicateRes = await patchMe({ profileLayout: { version: 1, blocks: duplicated } });
			expect(duplicateRes.status, `accepted a layout with two ${type} blocks`).toBe(400);
		}
		const twoBadges = [
			...mandatoryBlocks(),
			createProfileBlock("badges", "b1"),
			createProfileBlock("badges", "b2"),
		];
		expect((await patchMe({ profileLayout: { version: 1, blocks: twoBadges } })).status).toBe(400);
		expect((await privateUser()).profileLayout).toEqual(kept);
	});

	it("accepts a page of only the mandatory blocks, moved and resized", async () => {
		const only = {
			version: 1,
			blocks: [
				{ id: "id", type: "identity", span: 12, height: 6 },
				{ id: "pic", type: "avatar", span: 4, height: 7 },
				{ id: "art", type: "header", span: 8, height: 9 },
			],
		};
		expect((await patchMe({ profileLayout: only })).status).toBe(200);
		expect((await privateUser()).profileLayout).toEqual(only);
		expect((await publicUser()).profileLayout).toEqual(only);
	});
});
