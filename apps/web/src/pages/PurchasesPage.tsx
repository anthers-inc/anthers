// SPDX-License-Identifier: Apache-2.0
/**
 * The one-time receipts — what this account has bought, by the month it bought it.
 *
 * ⭐ **Purchases are a Library record rather than a setting.** A receipt is the permanent
 * consequence of a purchase, and the Library is where the account keeps what it owns; the
 * address is linked from the Library's sidebar so the two are one click apart. Settings used to
 * carry the list as a tab, which made a purchase history look like something to configure.
 */
import PurchasesSection from "../components/account/PurchasesSection";

export default function PurchasesPage() {
	return (
		<div className="max-w-3xl mx-auto px-4 py-8">
			<PurchasesSection />
		</div>
	);
}
