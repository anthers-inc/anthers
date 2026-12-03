// SPDX-License-Identifier: Apache-2.0
/**
 * The legal holds table names the hold each Lift acts on.
 *
 * 🚨 **"Lift" down a column of holds names none of them**, and a lifted hold keeps its row,
 * so the table routinely shows several rows with the same control. The row button has to
 * say which preservation it would end — by the subject's label when the server resolved
 * one, and by its type and id when the subject is gone — because the confirmation it opens
 * is the last place to notice the wrong account before a preservation ends.
 *
 * No test writes: nothing is placed, lifted or refreshed. The transport answers only the
 * session and the holds read each test supplies.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { accessibleName } from "../../lib/test-accessibility";
import { mockAdminReads, pageText, renderPage, settle } from "../../lib/test-reads";
import LegalHolds from "./LegalHolds";

let transport: ReturnType<typeof mockAdminReads>;

beforeEach(() => {
	transport = mockAdminReads();
});

afterEach(() => {
	transport.restore();
});

const PLACED_AT = "2026-11-30T12:00:00.000Z";

const ACTIVE_USER = {
	id: 1,
	subjectType: "user",
	subjectId: 9412,
	subjectLabel: "Mira Vale (@mira.test)",
	reason: "Preservation request, Denver PD, case 26-114873",
	note: "",
	placedBy: "operator@example.com",
	placedAt: PLACED_AT,
	expiresAt: "2027-11-30T23:59:59.999Z",
	liftedAt: null,
	liftedBy: null,
	state: "active",
};

const ACTIVE_GONE = {
	...ACTIVE_USER,
	id: 2,
	subjectType: "work",
	subjectId: 77,
	subjectLabel: null,
	reason: "Preservation request, a matter that names the Work by id",
};

const LIFTED = {
	...ACTIVE_USER,
	id: 3,
	subjectType: "report",
	subjectId: 15,
	subjectLabel: "Moderation Report #15",
	reason: "The matter concluded",
	liftedAt: "2026-12-01T09:00:00.000Z",
	liftedBy: "operator@example.com",
	state: "lifted",
};

describe("LegalHolds", () => {
	test("each Lift names the hold it would end, including one whose subject is gone", async () => {
		const mounted = renderPage(<LegalHolds />);
		try {
			expect(transport.reads[0].path).toBe("/api/admin/legal-holds");
			transport.reads[0].respond({
				status: 200,
				body: { holds: [ACTIVE_USER, ACTIVE_GONE, LIFTED] },
			});
			await settle();

			const rowButtons = [...document.querySelectorAll("tbody button")] as HTMLButtonElement[];
			expect(rowButtons.map(accessibleName)).toEqual([
				"Lift the hold on Mira Vale (@mira.test)",
				"Lift the hold on Work #77",
			]);
			// The visible label stays the short word the column shares.
			expect(rowButtons.map((b) => (b.textContent ?? "").trim())).toEqual(["Lift", "Lift"]);
			expect(new Set(rowButtons.map(accessibleName)).size).toBe(2);

			// The lifted row stays as the record and offers no action.
			expect(document.querySelectorAll("tbody tr")).toHaveLength(3);
			expect(pageText()).toContain("The matter concluded");
		} finally {
			mounted.unmount();
		}
	});
});
