// SPDX-License-Identifier: Apache-2.0
/**
 * The support record's structural contract after the 2026-12-01 split.
 *
 * The pieces are arrangements rather than behaviors: current support and the next charge
 * ahead of the collection, rung cards carrying their own split, creator Badges as a list, and
 * a five-month charge window that becomes one line when nothing was charged. The Time Pool
 * and the activity record that left Settings with them live on `/support` too, and are pinned
 * below. A refactor can quietly undo any of it while every card still renders.
 */
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (path: string) => readFileSync(join(import.meta.dir, path), "utf8");

const badges = read("BadgesSection.tsx");
const timePool = read("TimePoolSection.tsx");
const activity = read("ActivityDetailsSection.tsx");
const settings = read("../../pages/SettingsPage.tsx");
const support = read("../../pages/SupportPage.tsx");

describe("the Badges record leads with support and the next charge", () => {
	it("puts the support card before the creator list and the charges", () => {
		expect(badges).toContain("Next charge:");
		expect(badges.indexOf("<AnthersBadgeDetails")).toBeLessThan(
			badges.indexOf("Creators You Support"),
		);
		expect(badges.indexOf("Creators You Support")).toBeLessThan(badges.indexOf("Monthly Charges"));
	});

	it("has no aggregate selection or details interstitial", () => {
		expect(badges).not.toContain("All Badges");
		expect(badges).not.toContain("Badge Details");
		expect(badges).not.toContain("Multiple Badges Selected");
		expect(badges).not.toContain("BadgeTile");
	});

	it("gives each rung its own split from the model", () => {
		expect(badges).toContain("timePoolByTimeFor(rung.threshold)");
		expect(badges).toContain("stickerBudgetFor(rung.threshold)");
		expect(badges).toContain("supportLineFor(rung.threshold)");
	});

	it("draws the rolling five-month row from the server's charge record", () => {
		expect(badges).toContain("badge-months");
		expect(badges).toContain("Monthly Charges");
		expect(badges).toContain("Estimated");
		expect(badges).toContain("prorate");
	});

	it("collapses a window with no charges into one honest state", () => {
		expect(badges).toContain("No charges in the last five months.");
		expect(badges).toContain("!months.some((month) => month.badges.length > 0)");
	});

	it("names the billing link's destination rather than a scope", () => {
		expect(badges).toContain("Billing Portal");
		expect(badges).not.toContain("Manage Billing");
	});
});

describe("the support page owns the pool and the activity record", () => {
	it("is where the retired Settings tabs and public addresses forward", () => {
		expect(settings).not.toContain('{ id: "time"');
		expect(settings).not.toContain('{ id: "badges"');
		expect(settings).toContain('tabParam === "badges" || tabParam === "time"');
		expect(settings).toContain('Navigate to="/support"');
	});

	it("renders the pool above the activity record from one month", () => {
		expect(support).toContain("useState(currentCycleKey)");
		expect(support).toContain("<TimePoolSection cycle={cycle}");
		expect(support).toContain("<ActivityDetailsSection cycle={cycle} />");
		expect(support.indexOf("<TimePoolSection")).toBeLessThan(
			support.indexOf("<ActivityDetailsSection"),
		);
	});

	it("shows the by-time and directed halves of the same pool", () => {
		expect(timePool).toContain("Directed by You");
		expect(timePool).toContain("timePoolTotals");
		expect(timePool).toContain("stickerAmount");
	});

	it("renames the record and stops carrying its own month control", () => {
		expect(activity).toContain("Activity Details");
		expect(activity).not.toContain("This billing period");
		expect(activity).not.toContain("previousCycleKey");
		expect(activity).toContain("export default function ActivityDetailsSection({ cycle }");
	});

	it("leaves both records out of Settings and keeps the renamed tab", () => {
		expect(settings).not.toContain("<TimePoolSection");
		expect(settings).not.toContain("<ActivityDetailsSection");
		expect(settings).toContain('{ id: "activity", label: "Notifications & Data" }');
	});
});
