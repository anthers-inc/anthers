// SPDX-License-Identifier: Apache-2.0
/**
 * The card a shared profile is unfurled with.
 *
 * A Work's card image is its creator-authored thumbnail, so a profile's counterpart is composed
 * from what the profile page shows: the banner framed at 3:1 across the top, the portrait
 * overhanging its lower edge in a ring, and the profile's own facts beside it — display name,
 * handle and follower count, bio, website, location and member-since line. A creator with no
 * pictures still gets a card, because the words are the profile's too.
 *
 * ⚠️ **Why not just hand the crawler the avatar?** That is what the card read did until this
 * module, and it reads as the site's own logo whenever a creator's portrait is their mark —
 * Anthers' own account is the standing example. A square portrait also has the wrong aspect
 * for the card, so the unfurler crops it to a window nobody chose.
 *
 * ⚠️ **The banner is contained at its own 3:1 rather than cover-cropped to the card's 1.9:1.**
 * Cropping a banner to the card throws away a third of its width and, on a banner that is
 * mostly a wordmark, cuts the wordmark in half — the profile's own art then reads as a
 * mistake. The card is wide enough to give the banner its full width and keep the lower band
 * as the cream field the portrait, the facts and the mark sit on.
 *
 * ⭐ **The words are drawn as glyph paths, not as SVG `<text>`.** The API image carries no
 * browser font loader and no guarantee of system fonts, so the brand's own Fraunces and Nunito
 * Sans cuts are bundled in `@anthers/brand/fonts` and laid out with fontkit, which also lets
 * variable weights apply exactly the same on every host. Display names and bios are free text
 * and often styled with compatibility characters the brand faces do not carry (𝓐𝓶𝓪𝓲𝓰𝓾𝓻𝓲,
 * emoji, decorative dividers), so the copy is NFKC-normalized and every character the fonts
 * lack is dropped rather than left to render as a tofu box; decorative-only lines are dropped
 * with it. The profile's content lists stay out of it: a preview describes the person to
 * somebody who has not met their work yet.
 *
 * The composition degrades rather than fails: no banner leaves the cream ground, no portrait
 * leaves the facts at the left margin, and the caller still has the site card to fall back to
 * if the whole render throws.
 */

import * as fontkit from "fontkit";
import sharp from "sharp";

/** The card's own dimensions — the box every link unfurler crops an image into. */
export const CREATOR_CARD_WIDTH = 1200;
export const CREATOR_CARD_HEIGHT = 630;

/**
 * The palette, sampled from the brand's own artwork and the light Meadow theme rather than
 * restated from a token: the cream is `og-card.png`'s ground, so a profile card and the site's
 * own card agree on it; the ink and muted green match the profile page's `base-content`.
 */
const CREAM = "#F5F3E3";
const PEACH = "#F9C370";
const INK = "#193825";
const MUTED = "#5D6F62";

/** The banner's band — the card's full width at the banner's own 3:1. */
const BANNER_HEIGHT = CREATOR_CARD_WIDTH / 3;

/** The portrait's diameter, the ring drawn around it, and the card's own inset. */
const PORTRAIT = 168;
const RING = 6;
const MARGIN = 64;

/**
 * A creator with no banner gets a slightly larger portrait at the left of the cream field,
 * with the profile facts arranged beside it the way the page lays them out.
 */
const PORTRAIT_NO_BANNER = 220;

/** The wordmark's rendered height. Its width comes from the committed lockup's aspect. */
const WORDMARK_HEIGHT = 56;

/** The gap kept between the text column and the wordmark sharing the card's lower band. */
const WORDMARK_GAP = 24;

/** Type sizes and the bio's two-line budget, in card pixels. */
const NAME_SIZE = 44;
const HANDLE_SIZE = 20;
const BIO_SIZE = 18;
const BIO_LINE_HEIGHT = 25;
const BIO_MAX_LINES = 2;
const META_SIZE = 16;

/** The pictures and profile facts a profile's card is composed from. */
export interface CreatorCardArt {
	banner: Uint8Array | null;
	portrait: Uint8Array | null;
	profile: CreatorCardProfile;
}

/** The public profile facts the card's cream band carries. */
export interface CreatorCardProfile {
	displayName: string | null;
	/** The current handle, without the `@` the card prints. */
	handle: string;
	bio: string | null;
	websiteUrl: string | null;
	location: string | null;
	followerCount: number;
	memberSince: Date;
}

/** The profile's facts as the card prints them, after fitting them to its column. */
export interface CreatorCardCopy {
	name: string;
	handle: string;
	bio: string[];
	meta: string;
}

type CardFont = fontkit.Font;
type FontFamily = "fraunces" | "nunito";

/**
 * The bundled cuts, latin first and latin-ext as the fallback for the accented characters the
 * latin cut leaves out. They are the same OFL files the web app loads from public/fonts/.
 */
const FONT_FILES: Record<FontFamily, readonly [string, string]> = {
	fraunces: ["fraunces-normal-300-900-latin.woff2", "fraunces-normal-300-900-latin-ext.woff2"],
	nunito: ["nunito-sans-normal-400-latin.woff2", "nunito-sans-normal-400-latin-ext.woff2"],
};

let baseFonts: Record<FontFamily, CardFont[]> | null = null;
const faceCache = new Map<string, CardFont[]>();

/** Open one bundled cut, refusing a file that turns out to hold a collection instead. */
function openCardFont(file: string): CardFont {
	const opened = fontkit.openSync(Bun.resolveSync(`@anthers/brand/fonts/${file}`, import.meta.dir));
	if (!("layout" in opened)) throw new Error(`${file} is a font collection, not a single face`);
	return opened;
}

/** The family's cuts at one weight (and optical size, for Fraunces' display axis). */
function fontsFor(family: FontFamily, weight: number, opticalSize?: number): CardFont[] {
	if (!baseFonts) {
		baseFonts = {
			fraunces: FONT_FILES.fraunces.map(openCardFont),
			nunito: FONT_FILES.nunito.map(openCardFont),
		};
	}
	const key = `${family}:${weight}:${opticalSize ?? ""}`;
	let face = faceCache.get(key);
	if (!face) {
		face = baseFonts[family].map((font) => {
			const axes: Record<string, number> = { wght: weight };
			if (family === "fraunces" && opticalSize !== undefined) axes.opsz = opticalSize;
			return font.getVariation(axes);
		});
		faceCache.set(key, face);
	}
	return face;
}

/** Whether any cut in the stack has a real glyph for the code point. */
function supported(fonts: CardFont[], codePoint: number): boolean {
	return fonts.some((font) => font.hasGlyphForCodePoint(codePoint));
}

/**
 * Normalize compatibility forms (𝓐 → A, full-width letters, ligatures) and keep only what
 * the card's fonts can draw. Unsupported characters become spaces so removing an emoji or a
 * decorative bracket never glues its neighbours together, and a line with no letter or digit
 * left is dropped — a bio's row of stars or dots should not become a row of empty lines.
 */
function sanitize(raw: string, fonts: CardFont[]): string {
	const normalized = raw.normalize("NFKC").replace(/\r\n?/g, "\n");
	let output = "";
	for (const character of normalized) {
		if (character === "\n") {
			output += "\n";
			continue;
		}
		const codePoint = character.codePointAt(0) ?? 0;
		if (codePoint === 9) {
			output += " ";
			continue;
		}
		if (codePoint < 32) continue;
		output += supported(fonts, codePoint) ? character : " ";
	}
	return output
		.split("\n")
		.map((line) => line.replace(/\s+/g, " ").trim())
		.filter((line) => /[\p{L}\p{N}]/u.test(line))
		.join("\n");
}

interface FontSegment {
	font: CardFont;
	text: string;
}

/** Split a run where the primary cut lacks a glyph, so the latin-ext cut draws it instead. */
function segments(text: string, fonts: CardFont[]): FontSegment[] {
	const result: FontSegment[] = [];
	for (const character of text) {
		const codePoint = character.codePointAt(0) ?? 0;
		const font = fonts.find((candidate) => candidate.hasGlyphForCodePoint(codePoint)) ?? fonts[0]!;
		const last = result[result.length - 1];
		if (last?.font === font) last.text += character;
		else result.push({ font, text: character });
	}
	return result;
}

/** A run's advance width in card pixels. */
function measureWidth(text: string, fonts: CardFont[], size: number): number {
	let width = 0;
	for (const segment of segments(text, fonts)) {
		const run = segment.font.layout(segment.text);
		width += (run.advanceWidth * size) / segment.font.unitsPerEm;
	}
	return width;
}

/** The glyph outline for a line, with glyph coordinates already scaled to card pixels. */
function linePath(text: string, fonts: CardFont[], size: number): string {
	let penX = 0;
	let pathData = "";
	for (const segment of segments(text, fonts)) {
		const scale = size / segment.font.unitsPerEm;
		const run = segment.font.layout(segment.text);
		for (let index = 0; index < run.glyphs.length; index++) {
			const glyph = run.glyphs[index]!;
			const position = run.positions[index]!;
			const path = glyph.path
				.scale(scale, -scale)
				.translate(penX + position.xOffset * scale, -position.yOffset * scale);
			pathData += path.toSVG();
			penX += position.xAdvance * scale;
		}
	}
	return pathData;
}

/** Wrap one logical line at word boundaries, hard-breaking a word longer than the column. */
function wrapLine(text: string, fonts: CardFont[], size: number, maxWidth: number): string[] {
	const words = text.split(/\s+/).filter(Boolean);
	if (words.length === 0) return [];
	const lines: string[] = [];
	let current = "";
	for (const word of words) {
		const candidate = current ? `${current} ${word}` : word;
		if (measureWidth(candidate, fonts, size) <= maxWidth) {
			current = candidate;
			continue;
		}
		if (current) {
			lines.push(current);
			current = "";
		}
		if (measureWidth(word, fonts, size) <= maxWidth) {
			current = word;
			continue;
		}
		let chunk = "";
		for (const character of word) {
			if (measureWidth(chunk + character, fonts, size) > maxWidth && chunk) {
				lines.push(chunk);
				chunk = character;
			} else {
				chunk += character;
			}
		}
		current = chunk;
	}
	if (current) lines.push(current);
	return lines;
}

/** Shorten a line until it and the ellipsis fit the column. */
function ellipsize(text: string, fonts: CardFont[], size: number, maxWidth: number): string {
	const ellipsis = supported(fonts, 0x2026) ? "…" : "...";
	if (measureWidth(text + ellipsis, fonts, size) <= maxWidth) return text + ellipsis;
	const characters = [...text];
	while (
		characters.length > 0 &&
		measureWidth(`${characters.join("").trimEnd()}${ellipsis}`, fonts, size) > maxWidth
	) {
		characters.pop();
	}
	return `${characters.join("").trimEnd()}${ellipsis}`;
}

function fitLine(text: string, fonts: CardFont[], size: number, maxWidth: number): string {
	return measureWidth(text, fonts, size) <= maxWidth
		? text
		: ellipsize(text, fonts, size, maxWidth);
}

/** Wrap a bio to its line budget, ending the last kept line with an ellipsis when cut. */
function bioLines(
	raw: string | null,
	fonts: CardFont[],
	size: number,
	maxWidth: number,
	maxLines: number,
): string[] {
	if (!raw) return [];
	const clean = sanitize(raw, fonts);
	if (!clean) return [];
	const lines: string[] = [];
	for (const logical of clean.split("\n")) {
		for (const wrapped of wrapLine(logical, fonts, size, maxWidth)) lines.push(wrapped);
	}
	if (lines.length <= maxLines) return lines;
	const kept = lines.slice(0, maxLines);
	kept[maxLines - 1] = ellipsize(kept[maxLines - 1]!, fonts, size, maxWidth);
	return kept;
}

/** The host shown for a website, matching the profile page's own label. */
function websiteHost(url: string): string {
	const trimmed = url.trim();
	if (!trimmed) return "";
	try {
		return new URL(trimmed).hostname;
	} catch {
		return trimmed;
	}
}

/** "Member since October 2026", the profile page's form, in UTC so the server is stable. */
function memberSinceLabel(date: Date): string {
	return new Intl.DateTimeFormat("en-US", {
		month: "long",
		year: "numeric",
		timeZone: "UTC",
	}).format(date);
}

/**
 * The profile's facts as the card prints them.
 *
 * Exported for the suite to assert the copy rules — normalization, glyph stripping, wrapping,
 * clamping and the fallbacks — without having to read pixels back out of a rendered PNG.
 */
export function creatorCardCopy(profile: CreatorCardProfile, maxWidth: number): CreatorCardCopy {
	const nameFonts = fontsFor("fraunces", 650, NAME_SIZE);
	const handleFonts = fontsFor("nunito", 500);
	const bodyFonts = fontsFor("nunito", 400);
	const metaFonts = fontsFor("nunito", 500);

	const chosenName = sanitize((profile.displayName ?? "").trim(), nameFonts).replace(/\s+/g, " ");
	const fallbackName = sanitize(profile.handle, nameFonts).replace(/\s+/g, " ");
	const name = fitLine(chosenName || fallbackName, nameFonts, NAME_SIZE, maxWidth);

	const followerWord = profile.followerCount === 1 ? "follower" : "followers";
	const handleLine = sanitize(
		`@${profile.handle} · ${profile.followerCount} ${followerWord}`,
		handleFonts,
	).replace(/\s+/g, " ");
	const handle = fitLine(handleLine, handleFonts, HANDLE_SIZE, maxWidth);

	const bio = bioLines(profile.bio, bodyFonts, BIO_SIZE, maxWidth, BIO_MAX_LINES);

	const metaParts: string[] = [];
	const host = websiteHost(profile.websiteUrl ?? "");
	if (host) metaParts.push(host);
	const location = (profile.location ?? "").trim();
	if (location) metaParts.push(location);
	if (!Number.isNaN(profile.memberSince.getTime())) {
		metaParts.push(`Member since ${memberSinceLabel(profile.memberSince)}`);
	}
	const metaLine = sanitize(metaParts.join(" · "), metaFonts).replace(/\s+/g, " ");
	const meta = metaLine ? fitLine(metaLine, metaFonts, META_SIZE, maxWidth) : "";

	return { name, handle, bio, meta };
}

interface TextBlock {
	text: string;
	fonts: CardFont[];
	size: number;
	x: number;
	baseline: number;
	color: string;
}

/** The cream band's type, rendered as one transparent SVG overlay over the card's art. */
function textLayer(blocks: TextBlock[]): Buffer {
	const paths = blocks
		.filter((block) => block.text.length > 0)
		.map(
			(block) =>
				`<path d="${linePath(block.text, block.fonts, block.size)}" fill="${block.color}" transform="translate(${block.x} ${block.baseline})"/>`,
		);
	return Buffer.from(
		`<svg xmlns="http://www.w3.org/2000/svg" width="${CREATOR_CARD_WIDTH}" height="${CREATOR_CARD_HEIGHT}">${paths.join("")}</svg>`,
	);
}

/**
 * The lockup, resolved through the brand package rather than from a path relative to this
 * file: `@anthers/brand` is a workspace dependency of the API and ships in its image, so the
 * layout of that package stays the package's business.
 *
 * `light` is the dark-ink lockup, drawn for light grounds — which is where this card puts it.
 */
const lockupPath = () =>
	Bun.resolveSync("@anthers/brand/logo/web/lockup-oneline-light.png", import.meta.dir);

/** A circular window, used to punch a portrait's square into a disc. */
function portraitMask(size: number): Buffer {
	return Buffer.from(
		`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">
			<circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}" fill="#fff"/>
		</svg>`,
	);
}

/** The ring around a portrait, in whatever color reads against the ground beneath it. */
function portraitRing(size: number, color: string): Buffer {
	const box = size + RING * 2;
	return Buffer.from(
		`<svg xmlns="http://www.w3.org/2000/svg" width="${box}" height="${box}">
			<circle cx="${box / 2}" cy="${box / 2}" r="${size / 2 + RING / 2}"
				fill="none" stroke="${color}" stroke-width="${RING}"/>
		</svg>`,
	);
}

/**
 * Compose one creator's card.
 *
 * The portrait's center sits on the banner's lower edge when there is a banner, so it
 * overhangs the way the profile page's does. With no banner it becomes the left-hand portrait
 * on the cream ground, with the peach ring standing in for the seam the banner would have
 * given it, and the facts sit beside it. The wordmark keeps the lower-right corner.
 */
export async function composeCreatorCard(art: CreatorCardArt): Promise<Buffer> {
	const layers: sharp.OverlayOptions[] = [];
	const hasBanner = Boolean(art.banner);
	const hasPortrait = Boolean(art.portrait);

	if (art.banner) {
		layers.push({
			input: await sharp(art.banner, { failOn: "none" })
				.rotate()
				.resize(CREATOR_CARD_WIDTH, BANNER_HEIGHT, { fit: "cover", position: "center" })
				.png()
				.toBuffer(),
			top: 0,
			left: 0,
		});
	}

	const portraitSize = hasBanner ? PORTRAIT : PORTRAIT_NO_BANNER;
	const centerX = hasPortrait ? MARGIN + portraitSize / 2 : CREATOR_CARD_WIDTH / 2;
	const centerY = hasBanner ? BANNER_HEIGHT : CREATOR_CARD_HEIGHT / 2;

	if (art.portrait) {
		layers.push({
			input: portraitRing(portraitSize, hasBanner ? CREAM : PEACH),
			top: centerY - portraitSize / 2 - RING,
			left: centerX - portraitSize / 2 - RING,
		});
		layers.push({
			input: await sharp(art.portrait, { failOn: "none" })
				.rotate()
				.resize(portraitSize, portraitSize, { fit: "cover" })
				.composite([{ input: portraitMask(portraitSize), blend: "dest-in" }])
				.png()
				.toBuffer(),
			top: centerY - portraitSize / 2,
			left: centerX - portraitSize / 2,
		});
	}

	const lockup = await sharp(lockupPath()).resize({ height: WORDMARK_HEIGHT }).png().toBuffer();
	const { width: lockupWidth = 0 } = await sharp(lockup).metadata();
	const lockupLeft = CREATOR_CARD_WIDTH - MARGIN - lockupWidth;
	layers.push({
		input: lockup,
		top: hasBanner
			? BANNER_HEIGHT + (CREATOR_CARD_HEIGHT - BANNER_HEIGHT - WORDMARK_HEIGHT) / 2
			: CREATOR_CARD_HEIGHT - MARGIN - WORDMARK_HEIGHT,
		left: lockupLeft,
	});

	const textLeft = hasPortrait ? MARGIN + portraitSize + (hasBanner ? 32 : 36) : MARGIN;
	const textRight = hasBanner ? lockupLeft - WORDMARK_GAP : CREATOR_CARD_WIDTH - MARGIN;
	const copy = creatorCardCopy(art.profile, Math.max(120, textRight - textLeft));

	const nameFonts = fontsFor("fraunces", 650, NAME_SIZE);
	const handleFonts = fontsFor("nunito", 500);
	const bodyFonts = fontsFor("nunito", 400);
	const metaFonts = fontsFor("nunito", 500);
	const blocks: TextBlock[] = [];

	if (hasBanner) {
		blocks.push({
			text: copy.name,
			fonts: nameFonts,
			size: NAME_SIZE,
			x: textLeft,
			baseline: BANNER_HEIGHT + 58,
			color: INK,
		});
		blocks.push({
			text: copy.handle,
			fonts: handleFonts,
			size: HANDLE_SIZE,
			x: textLeft,
			baseline: BANNER_HEIGHT + 92,
			color: MUTED,
		});
		copy.bio.forEach((line, index) => {
			blocks.push({
				text: line,
				fonts: bodyFonts,
				size: BIO_SIZE,
				x: textLeft,
				baseline: BANNER_HEIGHT + 127 + index * BIO_LINE_HEIGHT,
				color: INK,
			});
		});
		if (copy.meta) {
			const lastBaseline =
				copy.bio.length > 0
					? BANNER_HEIGHT + 127 + (copy.bio.length - 1) * BIO_LINE_HEIGHT
					: BANNER_HEIGHT + 92;
			blocks.push({
				text: copy.meta,
				fonts: metaFonts,
				size: META_SIZE,
				x: textLeft,
				baseline: lastBaseline + 34,
				color: MUTED,
			});
		}
	} else {
		let baseline = copy.bio.length > 0 ? 250 : 270;
		blocks.push({
			text: copy.name,
			fonts: nameFonts,
			size: NAME_SIZE,
			x: textLeft,
			baseline,
			color: INK,
		});
		baseline += 36;
		blocks.push({
			text: copy.handle,
			fonts: handleFonts,
			size: HANDLE_SIZE,
			x: textLeft,
			baseline,
			color: MUTED,
		});
		if (copy.bio.length > 0) {
			baseline += 12;
			for (const line of copy.bio) {
				baseline += BIO_LINE_HEIGHT;
				blocks.push({
					text: line,
					fonts: bodyFonts,
					size: BIO_SIZE,
					x: textLeft,
					baseline,
					color: INK,
				});
			}
		}
		if (copy.meta) {
			baseline += 34;
			blocks.push({
				text: copy.meta,
				fonts: metaFonts,
				size: META_SIZE,
				x: textLeft,
				baseline,
				color: MUTED,
			});
		}
	}

	layers.push({ input: textLayer(blocks), top: 0, left: 0 });

	return await sharp({
		create: {
			width: CREATOR_CARD_WIDTH,
			height: CREATOR_CARD_HEIGHT,
			channels: 4,
			background: CREAM,
		},
	})
		.composite(layers)
		.png({ compressionLevel: 9 })
		.toBuffer();
}
