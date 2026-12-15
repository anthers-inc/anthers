// SPDX-License-Identifier: Apache-2.0
/**
 * The creator page layout write and read paths: the default a fresh account serves, the
 * full round trip through the public profile and both private serializers, and the strict
 * schema refusing a preset-shaped payload with anything executable or malformed in it.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
	addProfileBlock,
	createProfileBlock,
	defaultProfileLayout,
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

describe("a creator page layout", () => {
	it("starts as the default layout on every serializer", async () => {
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
		layout = { ...layout, bannerHeight: "medium" };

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
		const bad: unknown[] = [
			{ ...defaultProfileLayout(), version: 2 },
			{ ...defaultProfileLayout(), theme: "dark" },
			{
				...defaultProfileLayout(),
				blocks: [{ id: "x", type: "iframe", span: 6, height: 4, src: "https://example.com" }],
			},
			{
				...defaultProfileLayout(),
				blocks: [
					{ id: "x", type: "badges", span: 6, height: 4 },
					{ id: "x", type: "credits", span: 6, height: 4 },
				],
			},
			{
				...defaultProfileLayout(),
				blocks: [{ id: "x", type: "content", span: 99, height: 4, source: "all" }],
			},
			{
				...defaultProfileLayout(),
				blocks: [{ id: "x", type: "content", span: 6, height: 4, source: "<script>" }],
			},
			{
				...defaultProfileLayout(),
				blocks: [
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
					type: "badges",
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

	it("accepts an intentionally empty page and keeps it empty on read", async () => {
		const empty = { ...defaultProfileLayout(), bannerHeight: "tall", blocks: [] };
		expect((await patchMe({ profileLayout: empty })).status).toBe(200);
		expect((await privateUser()).profileLayout).toEqual(empty);
		expect((await publicUser()).profileLayout).toEqual(empty);
	});
});
