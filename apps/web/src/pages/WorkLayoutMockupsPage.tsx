// SPDX-License-Identifier: Apache-2.0

import { useSearchParams } from "@anthers/web-shared/router";
import { useEffect } from "react";
import LoggedInLayout from "../components/layout/LoggedInLayout";
import CatalogCenteredMockup from "../components/work/mockups/CatalogCenteredMockup";
import CatalogExclusiveMockup from "../components/work/mockups/CatalogExclusiveMockup";
import CatalogIndexMockup from "../components/work/mockups/CatalogIndexMockup";
import { MockupTheaterProvider } from "../components/work/mockups/CatalogRound2Shared";
import CatalogTabsMockup from "../components/work/mockups/CatalogTabsMockup";
import MastheadMockup from "../components/work/mockups/MastheadMockup";
import MockupAuth from "../components/work/mockups/MockupAuth";
import SplitStageMockup from "../components/work/mockups/SplitStageMockup";
import {
	MOCK_WORK_TYPES,
	MOCK_WORKS,
	type MockWorkType,
} from "../components/work/mockups/workMockupData";

const CONCEPTS = {
	split: { label: "1 · Split Stage", Component: SplitStageMockup },
	masthead: { label: "2 · Masthead", Component: MastheadMockup },
	index: { label: "3 · Catalog Index", Component: CatalogIndexMockup },
	exclusive: { label: "4 · Catalog · Exclusive Record", Component: CatalogExclusiveMockup },
	tabs: { label: "5 · Catalog · Tabbed Record", Component: CatalogTabsMockup },
	centered: { label: "6 · Catalog · Center Column Title", Component: CatalogCenteredMockup },
} as const;

type Concept = keyof typeof CONCEPTS;
type MockTheme = "light" | "dark";

function valueOrDefault<T extends string>(
	value: string | null,
	allowed: readonly T[],
	fallback: T,
): T {
	return value && allowed.includes(value as T) ? (value as T) : fallback;
}

export default function WorkLayoutMockupsPage() {
	const [params] = useSearchParams();
	if (params.get("chrome") === "1") {
		return (
			<MockupAuth>
				<LoggedInLayout>
					<WorkLayoutMockupsContent signedInChrome />
				</LoggedInLayout>
			</MockupAuth>
		);
	}
	return <WorkLayoutMockupsContent />;
}

function WorkLayoutMockupsContent({ signedInChrome = false }: { signedInChrome?: boolean }) {
	const [params, setParams] = useSearchParams();
	const concept = valueOrDefault<Concept>(
		params.get("concept"),
		Object.keys(CONCEPTS) as Concept[],
		"exclusive",
	);
	const workType = valueOrDefault<MockWorkType>(params.get("work"), MOCK_WORK_TYPES, "video");
	const theme = valueOrDefault<MockTheme>(params.get("theme"), ["light", "dark"], "dark");
	const showControls = params.get("controls") !== "0";
	const { Component } = CONCEPTS[concept];
	const work = MOCK_WORKS[workType];
	const ContentTag = signedInChrome ? "div" : "main";

	useEffect(() => {
		const root = document.documentElement;
		const previous = root.dataset.theme;
		root.dataset.theme = theme;
		document.title = `${CONCEPTS[concept].label} — ${work.title} — Work Layout Mockups`;
		return () => {
			if (previous) root.dataset.theme = previous;
			else delete root.dataset.theme;
		};
	}, [theme, concept, work.title]);

	function update(key: string, value: string) {
		setParams((current) => {
			const next = new URLSearchParams(current);
			next.set(key, value);
			return next;
		});
	}

	return (
		<div
			data-theme={theme}
			className={
				signedInChrome
					? "h-full min-h-0 bg-base-100 text-base-content"
					: "flex h-dvh min-h-0 flex-col bg-base-100 text-base-content"
			}
		>
			{showControls && (
				<div className="navbar nav-edge sticky top-0 z-40 min-h-0 shrink-0 bg-base-100 px-3 py-2 sm:px-5">
					<div className="navbar-start">
						<div className="mr-3 hidden xl:block">
							<p className="text-sm font-semibold">Work Layout Mockups</p>
							<p className="text-xs text-base-content/70">Meadow · digital Works</p>
						</div>
					</div>
					<div className="navbar-end ml-auto flex w-full flex-wrap items-end justify-end gap-2 sm:w-auto">
						<label className="label flex-col items-start gap-1 text-xs">
							Layout
							<select
								className="select select-sm w-52 sm:w-60"
								value={concept}
								onChange={(event) => update("concept", event.target.value)}
							>
								{Object.entries(CONCEPTS).map(([key, item]) => (
									<option key={key} value={key}>
										{item.label}
									</option>
								))}
							</select>
						</label>
						<label className="label flex-col items-start gap-1 text-xs">
							Work
							<select
								className="select select-sm w-32 sm:w-36"
								value={workType}
								onChange={(event) => update("work", event.target.value)}
							>
								{MOCK_WORK_TYPES.map((type) => (
									<option key={type} value={type}>
										{MOCK_WORKS[type].kindLabel}
									</option>
								))}
							</select>
						</label>
						<label className="label flex-col items-start gap-1 text-xs">
							Meadow
							<select
								className="select select-sm w-24"
								value={theme}
								onChange={(event) => update("theme", event.target.value)}
							>
								<option value="dark">Dark</option>
								<option value="light">Light</option>
							</select>
						</label>
						<label className="label flex-col items-start gap-1 text-xs">
							Chrome
							<select
								className="select select-sm w-28"
								value={signedInChrome ? "1" : "0"}
								onChange={(event) => update("chrome", event.target.value)}
							>
								<option value="0">None</option>
								<option value="1">Signed In</option>
							</select>
						</label>
					</div>
				</div>
			)}
			<MockupTheaterProvider>
				<ContentTag
					id={`mockup-${concept}-${workType}-${theme}`}
					className={signedInChrome ? "min-h-0" : "min-h-0 flex-1 overflow-y-auto"}
				>
					<Component work={work} />
				</ContentTag>
			</MockupTheaterProvider>
		</div>
	);
}
