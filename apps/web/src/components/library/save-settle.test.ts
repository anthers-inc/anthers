// SPDX-License-Identifier: Apache-2.0
/**
 * The Save button's bookmark fill classes: the solid icon sits over the outline, settled
 * visible when saved and receded when not, and carries the motion only once the button's
 * own request was confirmed (`armed`). A load or a failed request changes the resting
 * state with no transition classes at all.
 */
import { describe, expect, test } from "bun:test";
import { saveFillClass } from "./save-settle";

const MOTION = "transition-[opacity,transform] duration-base ease-settle";

describe("saveFillClass", () => {
	test("an unsaved, unarmed fill sits receded behind the outline with no motion", () => {
		const cls = saveFillClass(false, false);
		expect(cls).toContain("[transform:scale(0.82)]");
		expect(cls).not.toContain("transition-[opacity,transform]");
		expect(cls).not.toContain("duration-base");
	});

	test("a saved, unarmed fill covers the outline with no motion", () => {
		const cls = saveFillClass(true, false);
		expect(cls).toContain("[transform:scale(1)]");
		expect(cls).not.toContain("transition-[opacity,transform]");
	});

	test("an armed confirmed save carries the settle motion at rest", () => {
		const cls = saveFillClass(true, true);
		expect(cls).toContain(MOTION);
		expect(cls).toContain("[transform:scale(1)]");
	});

	test("an armed confirmed unsave carries the same motion, receded", () => {
		const cls = saveFillClass(false, true);
		expect(cls).toContain(MOTION);
		expect(cls).toContain("[transform:scale(0.82)]");
	});

	test("the motion uses the base duration and the house curve", () => {
		const cls = saveFillClass(true, true);
		expect(cls).toContain("duration-base");
		expect(cls).toContain("ease-settle");
		expect(cls).not.toContain("duration-slow");
	});

	test("the fill scales between a quiet press and rest, never past rest", () => {
		expect(saveFillClass(false, false)).toContain("scale(0.82)");
		expect(saveFillClass(true, false)).toContain("scale(1)");
		expect(saveFillClass(true, true)).not.toContain("scale(1.1");
	});
});
