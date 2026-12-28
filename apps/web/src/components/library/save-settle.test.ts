// SPDX-License-Identifier: Apache-2.0
/**
 * The Save button's bookmark fill classes: the solid icon sits over the outline, settled
 * visible when saved and receded when not, and carries the motion only once the button's
 * own request was confirmed (`armed`). A load or a failed request changes the resting
 * state with no transition classes at all.
 */
import { describe, expect, test } from "bun:test";
import { SAVE_FILL_MOTION, SAVE_FILL_RECEDED, SAVE_FILL_REST, saveFillClass } from "./save-settle";

describe("saveFillClass", () => {
	test("an unsaved, unarmed fill sits receded behind the outline with no motion", () => {
		const cls = saveFillClass(false, false);
		expect(cls).toContain(SAVE_FILL_RECEDED);
		expect(cls).not.toContain(SAVE_FILL_MOTION);
		expect(cls).not.toContain("scale(1)");
	});

	test("a saved, unarmed fill covers the outline with no motion", () => {
		const cls = saveFillClass(true, false);
		expect(cls).toContain(SAVE_FILL_REST);
		expect(cls).not.toContain(SAVE_FILL_MOTION);
	});

	test("an armed confirmed save carries the settle motion at rest", () => {
		const cls = saveFillClass(true, true);
		expect(cls).toContain(SAVE_FILL_MOTION);
		expect(cls).toContain(SAVE_FILL_REST);
	});

	test("an armed confirmed unsave carries the same motion, receded", () => {
		const cls = saveFillClass(false, true);
		expect(cls).toContain(SAVE_FILL_MOTION);
		expect(cls).toContain(SAVE_FILL_RECEDED);
	});

	test("the motion uses the base duration and the house curve", () => {
		expect(SAVE_FILL_MOTION).toContain("duration-base");
		expect(SAVE_FILL_MOTION).toContain("ease-settle");
		expect(SAVE_FILL_MOTION).toContain("transition-[opacity,transform]");
	});

	test("the fill scales between a quiet press and rest, never past rest", () => {
		expect(SAVE_FILL_RECEDED).toContain("scale(0.82)");
		expect(SAVE_FILL_REST).toContain("scale(1)");
	});
});
