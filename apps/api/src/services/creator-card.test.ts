// SPDX-License-Identifier: Apache-2.0
/**
 * The card a shared profile's link unfurls with.
 *
 * The composition has no page to look at and no unfurler in the suite, so what is asserted
 * here is geometry, the copy rules a creator's free text goes through, and the fallbacks that
 * decide what a creator without pictures gets: the card is the size every unfurler crops to,
 * a banner covers the ground, a portrait is cut to a disc so the ground shows at its corners,
 * the cream band carries ink for the profile's facts, and a creator with no pictures still
 * gets their words on the brand ground.
 */

import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import {
	CREATOR_CARD_HEIGHT,
	CREATOR_CARD_WIDTH,
	type CreatorCardProfile,
	composeCreatorCard,
	creatorCardCopy,
} from "./creator-card.js";

/** A flat image of the given color, standing in for a creator's upload. */
async function image(width: number, height: number, color: string): Promise<Buffer> {
	return await sharp({ create: { width, height, channels: 3, background: color } })
		.png()
		.toBuffer();
}

async function pixel(bytes: Buffer, left: number, top: number) {
	const { data } = await sharp(bytes)
		.extract({ left, top, width: 1, height: 1 })
		.raw()
		.toBuffer({ resolveWithObject: true });
	return [data[0], data[1], data[2]];
}

const CREAM_PIXEL = [245, 243, 227];

const PROFILE: CreatorCardProfile = {
	displayName: "A Card Fixture",
	handle: "card-fixture.test",
	bio: "Composing, drawing and building a garden.",
	websiteUrl: "https://example.com/garden",
	location: "Denver",
	followerCount: 2,
	memberSince: new Date("2026-10-19T22:09:24.528Z"),
};

// A portrait on its own is the left-hand portrait of the no-banner layout: 220px, vertically
// centered in the card's field.
const PORTRAIT_ALONE = 220;
const PORTRAIT_LEFT = 64;
const PORTRAIT_TOP = (CREATOR_CARD_HEIGHT - PORTRAIT_ALONE) / 2;

/** Count pixels in a rectangle that differ meaningfully from the cream ground. */
async function inkPixels(bytes: Buffer, left: number, top: number, width: number, height: number) {
	const { data, info } = await sharp(bytes)
		.extract({ left, top, width, height })
		.raw()
		.toBuffer({ resolveWithObject: true });
	let count = 0;
	for (let index = 0; index < data.length; index += info.channels) {
		const distance =
			Math.abs(data[index]! - CREAM_PIXEL[0]!) +
			Math.abs(data[index + 1]! - CREAM_PIXEL[1]!) +
			Math.abs(data[index + 2]! - CREAM_PIXEL[2]!);
		if (distance > 30) count++;
	}
	return count;
}

describe("composeCreatorCard", () => {
	it("renders the card's own dimensions", async () => {
		const card = await composeCreatorCard({
			banner: await image(1500, 500, "#0d1f12"),
			portrait: await image(400, 400, "#f9c370"),
			profile: PROFILE,
		});
		const meta = await sharp(card).metadata();
		expect(meta.format).toBe("png");
		expect(meta.width).toBe(CREATOR_CARD_WIDTH);
		expect(meta.height).toBe(CREATOR_CARD_HEIGHT);
	});

	it("covers the card with the banner rather than padding it", async () => {
		const card = await composeCreatorCard({
			banner: await image(1500, 500, "#0d1f12"),
			portrait: null,
			profile: PROFILE,
		});
		const [r, g, b] = await pixel(card, 600, 8);
		expect([r, g, b]).toEqual([13, 31, 18]);
	});

	it("draws the brand's cream ground when a creator has no banner", async () => {
		const card = await composeCreatorCard({ banner: null, portrait: null, profile: PROFILE });
		const [r, g, b] = await pixel(card, 4, 4);
		expect([r, g, b]).toEqual(CREAM_PIXEL);
	});

	it("cuts the portrait to a disc, so the ground shows at its corner", async () => {
		const card = await composeCreatorCard({
			banner: null,
			portrait: await image(400, 400, "#f9c370"),
			profile: PROFILE,
		});
		// The square's top-left corner lies outside the inscribed circle.
		expect(await pixel(card, PORTRAIT_LEFT + 2, PORTRAIT_TOP + 2)).toEqual(CREAM_PIXEL);
		// Its middle is the portrait itself.
		expect(await pixel(card, PORTRAIT_LEFT + 110, PORTRAIT_TOP + 110)).toEqual([249, 195, 112]);
	});

	it("draws the profile's name, bio and meta line on the cream band", async () => {
		const card = await composeCreatorCard({
			banner: await image(1500, 500, "#0d1f12"),
			portrait: await image(400, 400, "#f9c370"),
			profile: PROFILE,
		});
		// The name sits at the top of the band, the bio in the middle and the meta line below
		// it — each region has ink where the card draws type.
		expect(await inkPixels(card, 264, 420, 687, 45)).toBeGreaterThan(80);
		expect(await inkPixels(card, 264, 505, 687, 45)).toBeGreaterThan(80);
		expect(await inkPixels(card, 264, 545, 687, 30)).toBeGreaterThan(80);
	});

	it("still renders a card with words for a creator who has no pictures at all", async () => {
		const card = await composeCreatorCard({ banner: null, portrait: null, profile: PROFILE });
		const meta = await sharp(card).metadata();
		expect(meta.width).toBe(CREATOR_CARD_WIDTH);
		expect(meta.height).toBe(CREATOR_CARD_HEIGHT);
		// The name and the facts sit at the left margin when nothing pushes them right.
		expect(await inkPixels(card, 64, 230, 900, 180)).toBeGreaterThan(80);
	});

	it("keeps the bundled card fonts identical to the web app's copies", () => {
		const repo = join(import.meta.dir, "../../../..");
		for (const file of [
			"fraunces-normal-300-900-latin.woff2",
			"fraunces-normal-300-900-latin-ext.woff2",
			"nunito-sans-normal-400-latin.woff2",
			"nunito-sans-normal-400-latin-ext.woff2",
		]) {
			const bundled = readFileSync(join(repo, "packages/brand/fonts", file));
			const web = readFileSync(join(repo, "apps/web/public/fonts", file));
			expect(bundled.equals(web)).toBe(true);
		}
	});

	it("renders a card whose profile fields are all empty", async () => {
		const card = await composeCreatorCard({
			banner: null,
			portrait: null,
			profile: {
				displayName: null,
				handle: "bare.test",
				bio: null,
				websiteUrl: null,
				location: null,
				followerCount: 0,
				memberSince: new Date("2026-10-19T22:09:24.528Z"),
			},
		});
		const meta = await sharp(card).metadata();
		expect(meta.width).toBe(CREATOR_CARD_WIDTH);
		expect(meta.height).toBe(CREATOR_CARD_HEIGHT);
	});
});

describe("creatorCardCopy", () => {
	const width = 687;

	it("normalizes a styled display name and lists the profile's facts", () => {
		const copy = creatorCardCopy({ ...PROFILE, displayName: "𝓐𝓶𝓪𝓲𝓰𝓾𝓻𝓲" }, width);
		expect(copy.name).toBe("Amaiguri");
		expect(copy.handle).toBe("@card-fixture.test · 2 followers");
		expect(copy.bio).toEqual(["Composing, drawing and building a garden."]);
		expect(copy.meta).toBe("example.com · Denver · Member since October 2026");
	});

	it("drops emoji, decorative lines and unsupported symbols from the bio", () => {
		const copy = creatorCardCopy(
			{
				...PROFILE,
				bio: "𓊈Your dearest Worldbuilder, our stormiest nights💜𓊉\n. ₊ ⊹ . ₊ ⊹ .\n⬩➤ Writer ✎ x Game Dev🖳",
			},
			width,
		);
		expect(copy.bio).toEqual([
			"Your dearest Worldbuilder, our stormiest nights",
			"Writer x Game Dev",
		]);
	});

	it("clamps a long bio to two lines and ends the last kept line with an ellipsis", () => {
		const copy = creatorCardCopy(
			{
				...PROFILE,
				bio: "Here you can learn and here you can feel. ".repeat(20),
			},
			width,
		);
		expect(copy.bio).toHaveLength(2);
		expect(copy.bio[1]?.endsWith("…")).toBe(true);
	});

	it("falls back to the handle when the display name is unset or all decoration", () => {
		expect(creatorCardCopy({ ...PROFILE, displayName: null }, width).name).toBe(
			"card-fixture.test",
		);
		expect(creatorCardCopy({ ...PROFILE, displayName: "💜🎮" }, width).name).toBe(
			"card-fixture.test",
		);
	});

	it("clamps an overlong name and meta line to the column", () => {
		const copy = creatorCardCopy(
			{
				...PROFILE,
				displayName: "A".repeat(200),
				location: "Somewhere Very Far Away ".repeat(20),
			},
			width,
		);
		expect(copy.name.endsWith("…")).toBe(true);
		expect(copy.name.length).toBeLessThan(200);
		expect(copy.meta.endsWith("…")).toBe(true);
	});

	it("keeps accented characters the latin-ext cut supplies", () => {
		const copy = creatorCardCopy(
			{ ...PROFILE, displayName: "Łódź Studio", bio: "Pisze o źdźble." },
			width,
		);
		expect(copy.name).toBe("Łódź Studio");
		expect(copy.bio).toEqual(["Pisze o źdźble."]);
	});

	it("drops empty optional fields and singularizes one follower", () => {
		const copy = creatorCardCopy(
			{
				...PROFILE,
				displayName: "A Card Fixture",
				websiteUrl: null,
				location: "",
				followerCount: 1,
			},
			width,
		);
		expect(copy.handle).toBe("@card-fixture.test · 1 follower");
		expect(copy.meta).toBe("Member since October 2026");
	});
});
