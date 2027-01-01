// SPDX-License-Identifier: Apache-2.0
/**
 * The Stripe product tax code each charge line carries, per the tax posture's *What Gets
 * Taxed* table.
 *
 * Taxability follows **what the buyer receives**, and the code is how Stripe Tax knows that:
 * it decides each jurisdiction's rate and whether the line is taxable at all, applying
 * whichever rule is in force on the date of sale. Getting it wrong fails in both directions —
 * under-collected tax is owed from Anthers' own funds, and over-collected tax has to be
 * remitted or refunded.
 *
 * 🚨 **`physical` and `service` Works are refused at checkout rather than given a code**,
 * because nothing has a fulfillment mechanism behind it: `purchaseTaxCode` returns `null`
 * for both, and the generic checkout paths read that as a refusal.
 *
 * `software` carries `txcd_10202000` (Downloadable Software — personal use). Colorado's
 * state exemption for downloaded non-game software applies before 2027; HB26-1223 makes
 * computer software taxable from January 1, 2027 (including remote access), and Stripe Tax
 * applies that rule by `tax_date` with the Colorado switch at `2027-01-01T07:00:00Z`
 * (midnight MST).
 *
 * `game` stays on `txcd_10201000` (Video Games — downloaded): Stripe Tax already rates
 * that category taxable in Colorado on both sides of January 1, 2027, and the Work model
 * has no column separating embedded play from a downloaded build — a `game` is either with
 * no field saying which. Both delivery modes are taxed in Colorado from January 1, 2027.
 *
 * Subscription boundary: Badges and perks ride `txcd_10402200`, `txcd_20030000` and
 * `txcd_90000001` (and `txcd_99999999`), none of which changes state taxability between
 * December 31, 2026 and January 1, 2027, so monthly renewal `automatic_tax` needs no date
 * split. If a future perk or gate moves a subscription line onto a software tax code,
 * account for DOR's recurring-payment sale-date rule and Stripe's Colorado-midnight switch
 * (`2027-01-01T07:00:00Z` is after early-UTC renewal charges on the 1st).
 */

import type { WorkType } from "./content.js";

export type { WorkType };

/**
 * The Stripe product tax code for a Work of `type`, or null when that type is not sold.
 *
 * Pure, so the checkout path, the cart path and the tests all read the one mapping — the
 * posture is a table, and a table that lives in more than one place is two tables the moment
 * one of them changes.
 */
export function purchaseTaxCode(type: WorkType): string | null {
	switch (type) {
		case "video":
			// Video Work — permanent streamed access to audiovisual content.
			return "txcd_10402000";
		case "music":
		case "audio":
			// Music/audio Work — permanent streamed access to audio content.
			return "txcd_10401000";
		case "text":
		case "ebook":
			// Written Work — permanent access to pages of text.
			return "txcd_10302000";
		case "comic":
			// Comic — permanent access to pages of images.
			return "txcd_10503000";
		case "image":
			// Image — permanent access to a single image.
			return "txcd_10501000";
		case "game":
			// Video game — downloaded builds and embedded play alike; already taxed in CO.
			return "txcd_10201000";
		case "software":
			// Downloadable software — CO-exempt before 2027, taxable from 2027-01-01T07:00Z.
			return "txcd_10202000";
		case "physical":
		case "service":
			// Refused on the generic path — the merch path carries its own code constant
			// for physical goods (see the header; the generic checkout cannot fulfill a
			// thing, so it never names a tax code for one).
			return null;
	}
}

/**
 * The tax code a merch (physical) sale's **shipping line** carries: `txcd_92010001`,
 * Shipping — a shipping charge in conjunction with the sale of physical goods. Verified
 * against Stripe's published tax-code table on 2026-10-08. Colorado keeps separately
 * stated shipping untaxed, which is the posture's reason Printful's shipping rides its
 * own line rather than folding into the goods price (the Tax and Compliance Plan).
 */
export const SHIPPING_TAX_CODE = "txcd_92010001";

/**
 * What a creator's physical good is, for tax — the category they choose and the Stripe
 * code it carries.
 *
 * 🚨 **A creator's good cannot inherit the clothing code the Anthers shirts used.** A
 * hand-thrown mug taxed as clothing is a wrong return filed without anybody noticing, and
 * the goods that will sell first are exactly the ones no built-in category anticipated.
 * The list is deliberately short and only carries codes verified against Stripe's
 * published table: a category whose code nobody has checked is a category that files a
 * wrong return, and adding one is a research pass rather than a line in a map.
 */
export const PHYSICAL_TAX_CATEGORIES = {
	general: {
		code: "txcd_99999999",
		label: "General Physical Goods",
		detail: "A print, a mug, a figure, anything that ships and is not clothing.",
	},
	clothing: {
		code: "txcd_30011000",
		label: "Clothing or footwear",
		detail: "A shirt, a hat, a hand-knitted garment.",
	},
} as const;

/** The categories a physical listing may name. */
export type PhysicalTaxCategory = keyof typeof PHYSICAL_TAX_CATEGORIES;

/** Whether a value names a category we can price. */
export function isPhysicalTaxCategory(value: string): value is PhysicalTaxCategory {
	return Object.hasOwn(PHYSICAL_TAX_CATEGORIES, value);
}

/**
 * The code for a rung that buys nothing: `txcd_90000001`.
 *
 * ⚠️ **Stripe's own label for this code is "Cash Donation", and that is Stripe's word,
 * not ours.** A Badge is a subscription purchase and never a donation; the noun is
 * reserved for the charitable giving channel, which is not built. A rung that names
 * Support buys the standing of supporting its creator and nothing else, so this is the
 * code it carries.
 */
export const SUPPORT_TAX_CODE = "txcd_90000001";

/**
 * The code for a streamed-audiovisual subscription line — an Anthers Badge, or a creator
 * Badge that opens gated streaming Works. `txcd_10402200`.
 */
export const STREAMED_SUBSCRIPTION_TAX_CODE = "txcd_10402200";
