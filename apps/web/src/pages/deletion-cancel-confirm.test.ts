// SPDX-License-Identifier: Apache-2.0
/**
 * The deletion-cancel sign-in warning's client contract (route: `/auth/cancel-deletion`).
 *
 * Behavior of the token, cancel, and session lives server-side and is pinned by
 * `apps/api/src/__tests__/deletion-confirm-signin.test.ts`. What this pins is what a
 * refactor of the page could quietly undo while every API test stayed green: that the
 * route is reachable while signed out, that both explicit answers post to the cookie-
 * backed endpoints rather than passing a `userId`, and that the warning states what
 * confirming and declining each do.
 */
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const stripComments = (source: string) =>
	source.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/^\s*\/\/.*$/gm, " ");

const PAGE = stripComments(
	readFileSync(join(import.meta.dir, "DeletionCancelConfirmPage.tsx"), "utf8"),
);
const APP = stripComments(readFileSync(join(import.meta.dir, "../App.tsx"), "utf8"));

describe("deletion-cancel confirmation page wiring", () => {
	it("is mounted as a signed-out route in App.tsx (lazy, never behind ProtectedRoute)", () => {
		expect(APP).toContain('lazy(() => import("./pages/DeletionCancelConfirmPage"))');
		const route = APP.slice(
			APP.indexOf('<Route path="/auth/cancel-deletion"'),
			APP.indexOf('path="/finish"'),
		);
		expect(route).toContain("<DeletionCancelConfirmPage />");
		expect(route).not.toContain("<ProtectedRoute");
	});

	it("states the warning and both consequences in plain sentences, without dashes", () => {
		expect(PAGE).toContain("Deletion is scheduled for this account");
		expect(PAGE).toContain("and signing in cancels it.");
		expect(PAGE).toContain(
			"Confirming cancels the deletion for the whole account and signs you in.",
		);
		expect(PAGE).toContain("does not sign you in.");
		expect(PAGE).not.toContain("—");
		expect(PAGE).not.toContain("–");
	});

	it("offers explicit Chicago title-case actions for both choices", () => {
		expect(PAGE).toContain("Sign In and Cancel Deletion");
		expect(PAGE).toContain("Keep Deletion Scheduled");
	});

	it("posts confirm and decline to the cookie-backed endpoints without passing a user id", () => {
		expect(PAGE).toContain(
			'apiFetch("/api/auth/deletion-confirmation/confirm", { method: "POST" })',
		);
		expect(PAGE).toContain(
			'apiFetch("/api/auth/deletion-confirmation/decline", { method: "POST" })',
		);
		expect(PAGE).not.toContain("userId");
	});

	it("merges the scratch cart before refreshing auth on confirm, and lands on /login on decline", () => {
		const confirmBody = PAGE.slice(PAGE.indexOf("const confirm = useCallback"));
		expect(confirmBody.indexOf("await mergeIntoServerCart()")).toBeLessThan(
			confirmBody.indexOf("await refreshUser()"),
		);
		expect(PAGE).toContain('navigate("/login?deletion=declined", { replace: true })');
	});
});
