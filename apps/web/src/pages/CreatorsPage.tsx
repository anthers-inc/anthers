// SPDX-License-Identifier: Apache-2.0

import CreatorCard from "@anthers/web-shared/creator/CreatorCard";
import { client } from "@anthers/web-shared/rpc";
import type { PublicUser } from "@anthers/web-shared/types";
import EmptyState from "@anthers/web-shared/ui/EmptyState";
import LoadingSpinner from "@anthers/web-shared/ui/LoadingSpinner";
import { useCallback, useEffect, useState } from "react";

export default function CreatorsPage() {
	const [creators, setCreators] = useState<PublicUser[] | null>(null);
	const [nextCursor, setNextCursor] = useState<string | null>(null);
	const [loading, setLoading] = useState(true);
	const [loadingMore, setLoadingMore] = useState(false);

	useEffect(() => {
		setLoading(true);
		client.api.accounts.creators
			.$get()
			.then(async (res) => {
				if (!res.ok) return;
				const data = await res.json();
				setCreators(data.creators);
				setNextCursor(data.nextCursor ?? null);
			})
			.catch((err) => console.error("Failed to load creators:", err))
			.finally(() => setLoading(false));
	}, []);

	const loadMore = useCallback(async () => {
		if (!nextCursor || loadingMore) return;
		setLoadingMore(true);
		try {
			const res = await client.api.accounts.creators.$get({ query: { cursor: nextCursor } });
			if (!res.ok) return;
			const data = await res.json();
			const incoming = data.creators ?? [];
			setCreators((current) => {
				const existing = current ?? [];
				const seen = new Set(existing.map((creator) => creator.id));
				return [...existing, ...incoming.filter((creator) => !seen.has(creator.id))];
			});
			setNextCursor(data.nextCursor ?? null);
		} finally {
			setLoadingMore(false);
		}
	}, [nextCursor, loadingMore]);

	return (
		<div className="container mx-auto px-4 py-8">
			<h1 className="text-3xl font-bold mb-6">Creators</h1>

			{loading ? (
				<div className="flex justify-center py-16">
					<LoadingSpinner size="lg" />
				</div>
			) : !creators || creators.length === 0 ? (
				<EmptyState
					title="No creators yet"
					description="Be the first to start creating on Anthers."
				/>
			) : (
				<>
					<div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
						{creators.map((creator) => (
							<CreatorCard key={creator.id} creator={creator} />
						))}
					</div>
					{nextCursor && (
						<div className="mt-8 flex justify-center">
							<button
								type="button"
								className="btn btn-outline btn-sm"
								onClick={() => void loadMore()}
								disabled={loadingMore}
							>
								{loadingMore ? "Loading…" : "Load more creators"}
							</button>
						</div>
					)}
				</>
			)}
		</div>
	);
}
