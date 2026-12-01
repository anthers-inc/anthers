// SPDX-License-Identifier: Apache-2.0
/**
 * The support record's structural contract after the 2026-12-01 split.
 *
 * The pieces Parker asked for are mostly arrangements rather than behaviors: one collection
 * with Anthers first, the All Badges selection, the details section and its
 * Multiple-Badges-Selected state, and the Time Pool above the activity record that follows the
 * month it divides. They left Settings together for `/support`, where the same arrangement is
 * now pinned — a refactor can quietly undo any of it while every card still renders.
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

describe("the Badges tab is one collection", () => {
	it("puts the Anthers tile before the creator tiles", () => {
		expect(badges).toContain('name="Anthers"');
		expect(badges.indexOf('name="Anthers"')).toBeLessThan(badges.indexOf("{creatorBadges.map"));
	});

	it("offers the whole collection as one wide control", () => {
		expect(badges).toContain("All Badges");
		expect(badges).toContain('aria-pressed={selected === "all"}');
	});

	it("keeps the details section and its all-badges state", () => {
		expect(badges).toContain("Badge Details");
		expect(badges).toContain("Multiple Badges Selected");
	});

	it("draws the rolling five-month row from the server's charge record", () => {
		expect(badges).toContain("badge-months");
		expect(badges).toContain("Monthly Charges");
		expect(badges).toContain("Estimated");
		expect(badges).toContain("prorate");
	});

	it("no longer carries the Time Pool table", () => {
		expect(badges).not.toContain("Where Your Month Went");
		expect(badges).not.toContain("cycleTableTotals");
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
