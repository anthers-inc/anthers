// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "bun:test";
import {
	PUBLISHING_DOWN_RECHECK_MS,
	PUBLISHING_RECHECK_MS,
	type PublishingState,
	publishingPollDelay,
} from "./publishing";

function state(reachable: boolean): Pick<PublishingState, "server"> {
	return {
		server: {
			reachable,
			downSince: null,
			statusUrl: null,
			accountPage: true,
		},
	};
}

describe("publishingPollDelay", () => {
	it("waits less while the identity server is reported down, so recovery clears the banner", () => {
		expect(publishingPollDelay(state(true))).toBe(PUBLISHING_RECHECK_MS);
		expect(publishingPollDelay(state(false))).toBe(PUBLISHING_DOWN_RECHECK_MS);
		expect(publishingPollDelay(null)).toBe(PUBLISHING_RECHECK_MS);
		expect(PUBLISHING_DOWN_RECHECK_MS).toBeLessThan(PUBLISHING_RECHECK_MS);
	});
});
