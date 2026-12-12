// SPDX-License-Identifier: Apache-2.0
/**
 * The support and attention record — the Badges an account holds and the time they divide.
 *
 * 🚨 **This is a record, not a preference.** Badges and the Time Pool were settings tabs, which
 * put a monthly support relationship and an activity history beside theme choices and content
 * filters. They are consequences of decisions made elsewhere, so they live on their own page and
 * Settings keeps only the controls that decide how the account behaves.
 *
 * ⭐ **The pool and the record share one month here as they did in Settings.** The Time Pool
 * breakdown and the activity record it divides by describe the same period, so one selector above
 * both keeps them from drifting apart.
 */
import { currentCycleKey } from "@anthers/shared/billing-cycle";
import { HeartIcon } from "@heroicons/react/24/outline";
import { useState } from "react";
import ActivityDetailsSection from "../components/account/ActivityDetailsSection";
import BadgesSection from "../components/account/BadgesSection";
import TimePoolSection from "../components/account/TimePoolSection";
import TabHeader from "../components/layout/TabHeader";
import { useHashFocus } from "../lib/use-hash-focus";

export default function SupportPage() {
	// The activity record sits below a month's Badges and pool; a search result for it
	// carries its anchor rather than dropping the reader at the top of the page.
	useHashFocus();

	return (
		<div className="max-w-3xl mx-auto px-4 py-8">
			<TabHeader
				icon={HeartIcon}
				title="Your Support"
				subtitle="The Badges you hold and the time they divide. Changing what you give happens on the creator's page; this page is the record of what your support did."
			/>

			<BadgesSection />
			<TimeAndActivity />
		</div>
	);
}

function TimeAndActivity() {
	const [cycle, setCycle] = useState(currentCycleKey);
	return (
		<section aria-labelledby="time-activity-heading" className="mt-8">
			<h2 id="time-activity-heading" className="text-xl font-bold mb-4">
				Time & Activity
			</h2>
			<TimePoolSection cycle={cycle} onCycleChange={setCycle} />
			<ActivityDetailsSection cycle={cycle} />
		</section>
	);
}
