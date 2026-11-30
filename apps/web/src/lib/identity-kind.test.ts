// SPDX-License-Identifier: Apache-2.0
/**
 * The classification rule behind the identity cards.
 *
 * Here because the failure is silent: a hosted identity drawn as a brought one is a page that
 * explains the wrong arrangement with full confidence, and only a test can tell it apart from
 * the right page.
 */
import { describe, expect, it } from "bun:test";
import { identityKind } from "./identity-kind";

const suffix = "anthers.test";
const hostedHandle = "someone.anthers.test";

describe("identityKind", () => {
	it("trusts the publishing route over the suffix, in both directions", () => {
		expect(
			identityKind({
				publishing: { route: "hosted" },
				hostedHandleSuffix: null,
				handle: hostedHandle,
			}),
		).toBe("hosted");
		expect(
			identityKind({
				publishing: { route: "granted" },
				hostedHandleSuffix: suffix,
				handle: hostedHandle,
			}),
		).toBe("brought");
	});

	it("uses the suffix when publishing has not answered", () => {
		expect(
			identityKind({ publishing: null, hostedHandleSuffix: suffix, handle: hostedHandle }),
		).toBe("hosted");
		expect(
			identityKind({
				publishing: null,
				hostedHandleSuffix: suffix,
				handle: "someone.bsky.social",
			}),
		).toBe("brought");
	});

	it("answers unknown, never brought, when the configuration read failed", () => {
		expect(identityKind({ publishing: null, hostedHandleSuffix: null, handle: hostedHandle })).toBe(
			"unknown",
		);
	});

	it("treats a server with no suffix as reporting none", () => {
		expect(identityKind({ publishing: null, hostedHandleSuffix: "", handle: hostedHandle })).toBe(
			"brought",
		);
	});
});
