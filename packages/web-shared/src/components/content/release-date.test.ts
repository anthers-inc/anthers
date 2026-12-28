// SPDX-License-Identifier: Apache-2.0
/**
 * The release beat's state machine and its confirmation line.
 *
 * The beat is the one moment the site acknowledges a release, so its rules are narrow and
 * worth pinning: it lights only on an arrival, a fade only leaves the lit state, a stale
 * timer cannot bring a line back, and a surface that mounts on an already-released Work
 * plays nothing at all.
 */
import { describe, expect, it } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
	RELEASE_CONFIRM_MS,
	type ReleaseBeat,
	ReleaseConfirmation,
	releaseBeatPhase,
	useReleaseBeat,
} from "./release-date";

describe("releaseBeatPhase", () => {
	it("lights the confirmation on a release and puts it out on an unrelease", () => {
		expect(releaseBeatPhase("off", "released")).toBe("lit");
		expect(releaseBeatPhase("lit", "unreleased")).toBe("off");
	});

	it("fades a lit line and only clears a line that was fading", () => {
		expect(releaseBeatPhase("lit", "fade")).toBe("leaving");
		expect(releaseBeatPhase("leaving", "fade")).toBe("leaving");
		expect(releaseBeatPhase("off", "fade")).toBe("off");
		expect(releaseBeatPhase("leaving", "gone")).toBe("off");
		// A stale clear on a lit line leaves it lit rather than hiding it mid-beat.
		expect(releaseBeatPhase("lit", "gone")).toBe("lit");
	});

	it("keeps the confirmation lit for a few seconds before it fades", () => {
		expect(RELEASE_CONFIRM_MS).toBeGreaterThanOrEqual(2000);
		expect(RELEASE_CONFIRM_MS).toBeLessThanOrEqual(6000);
	});
});

describe("useReleaseBeat", () => {
	/** The hook's initial state, which is all a server render sees: no effects have run. */
	function initialBeat(released: boolean): ReleaseBeat {
		function Probe() {
			const beat = useReleaseBeat(released);
			return createElement("output", {
				"data-key": String(beat.key),
				"data-pulsing": String(beat.pulsing),
				"data-confirming": String(beat.confirming),
				"data-leaving": String(beat.leaving),
			});
		}
		const html = renderToStaticMarkup(createElement(Probe));
		const attr = (name: string) => html.match(new RegExp(`${name}="([^"]*)"`))?.[1];
		return {
			key: Number(attr("data-key")),
			pulsing: attr("data-pulsing") === "true",
			confirming: attr("data-confirming") === "true",
			leaving: attr("data-leaving") === "true",
		};
	}

	it("plays nothing when the surface mounts on an already-released Work", () => {
		expect(initialBeat(true)).toEqual({
			key: 0,
			pulsing: false,
			confirming: false,
			leaving: false,
		});
		expect(initialBeat(false)).toEqual({
			key: 0,
			pulsing: false,
			confirming: false,
			leaving: false,
		});
	});
});

describe("ReleaseConfirmation", () => {
	const render = (confirming: boolean, leaving: boolean): string =>
		renderToStaticMarkup(createElement(ReleaseConfirmation, { confirming, leaving }));

	it("is absent when no beat is playing", () => {
		expect(render(false, false)).toBe("");
	});

	it("announces the release in a status region and fades on its way out", () => {
		const lit = render(true, false);
		expect(lit).toContain('role="status"');
		expect(lit).toContain("Released");
		expect(lit).toContain("opacity-100");
		const leaving = render(true, true);
		expect(leaving).toContain("opacity-0");
	});
});
