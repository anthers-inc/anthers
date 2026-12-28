// SPDX-License-Identifier: Apache-2.0
/**
 * The turn direction and its keyframes, tested without a browser.
 *
 * The direction is what makes the transition read as travel instead of a generic dissolve:
 * a forward turn enters from the right, a back turn from the left, and a move that did not
 * change the position has none at all. The final keyframe is the element's own resting
 * layout, which is what a skipped animation leaves on screen.
 */

import { describe, expect, it } from "bun:test";
import { PAGE_TURN_TRAVEL, PANEL_TURN_TRAVEL, turnDirection, turnKeyframes } from "./comic-turn";

describe("turnDirection", () => {
	it("reads a move to a later page or panel as forward", () => {
		expect(turnDirection(1, 2)).toBe("forward");
		expect(turnDirection(2, 4)).toBe("forward");
	});

	it("reads a move to an earlier page or panel as back", () => {
		expect(turnDirection(4, 1)).toBe("back");
		expect(turnDirection(2, 1)).toBe("back");
	});

	it("has no direction when the position did not move", () => {
		expect(turnDirection(2, 2)).toBeNull();
	});
});

describe("turnKeyframes", () => {
	it("enters a forward turn from the right and settles to the final layout", () => {
		const frames = turnKeyframes("forward", PAGE_TURN_TRAVEL);
		expect(frames[0]).toEqual({ opacity: 0, transform: "translateX(16px)" });
		expect(frames[frames.length - 1]).toEqual({ opacity: 1, transform: "none" });
	});

	it("enters a back turn from the left with the panel's own travel", () => {
		const frames = turnKeyframes("back", PANEL_TURN_TRAVEL);
		expect(frames[0]).toEqual({ opacity: 0, transform: "translateX(-12px)" });
		expect(frames[frames.length - 1]).toEqual({ opacity: 1, transform: "none" });
	});
});
