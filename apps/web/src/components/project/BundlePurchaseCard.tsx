// SPDX-License-Identifier: Apache-2.0
/**
 * The Project's bundle offer, on the Project's own page.
 *
 * ⭐ **A bundle is a purchase of permanence.** A Badge opens a Work while the support
 * lasts; buying the bundle keeps every Work it grants in the Library for good, even if
 * the Badge lapses or the creator repriced the Work. The card says that where the buyer
 * decides, because the difference between temporary access and a purchase is the whole
 * reason someone who already has a Badge might still want the bundle.
 *
 * ⚠️ **The completion price is the server's arithmetic, never the client's.** The card
 * renders the figures the Project's detail response computed for this viewer (`owned`,
 * `remaining`, `completion`); it never multiplies a price by a proportion itself. A
 * price shown here and a price charged at checkout have to be the same number, and the
 * only way to keep them the same is to have one author.
 *
 * A signed-out visitor sees the whole-bundle price and the reason an account is required,
 * but no buy door: a bundle's completion depends on what the account already purchased,
 * so there is nothing honest to add to a scratch cart.
 */

import { withNextPath } from "@anthers/shared/next-path";
import { useAuth } from "@anthers/web-shared/auth";
import { Link, useLocation, useNavigate } from "@anthers/web-shared/router";
import type { Project } from "@anthers/web-shared/types";
import { BoltIcon, CheckIcon, ShoppingCartIcon } from "@heroicons/react/24/outline";
import { useState } from "react";
import { useCart } from "@/lib/cart";

export default function BundlePurchaseCard({
	project,
	preview = false,
}: {
	project: Project;
	/** View As — the owner's imagined-user reading; the offer shows, the buy doors do not. */
	preview?: boolean;
}) {
	const bundle = project.bundle;
	const { isAuthenticated, isLoading } = useAuth();
	const { add, hasProject } = useCart();
	const navigate = useNavigate();
	const location = useLocation();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	if (!bundle) return null;

	// A bundle that cannot be bought is not advertised. `nothing_left` is the one
	// refusal that is good news, because it means the viewer already owns everything.
	const allOwned = bundle.refusal === "nothing_left";
	if (!bundle.purchasable && !allOwned) return null;

	const inCart = hasProject(project.id);
	const price = bundle.completion ?? bundle.price;
	const fullSaving = Number(bundle.saving) > 0 ? bundle.saving : null;
	const partialSaving = Number(bundle.completionSaving) > 0 ? bundle.completionSaving : null;
	const back = `${location.pathname}${location.search}`;

	const addBundle = async (go: boolean) => {
		if (!project.creator?.handle) return;
		setBusy(true);
		setError(null);
		const result = await Promise.resolve(
			add({
				kind: "project",
				projectId: project.id,
				title: project.title,
				price,
				creatorHandle: project.creator.handle,
				thumbnail: project.thumbnail,
				bundle: {
					workCount: bundle.workCount,
					ownedCount: bundle.ownedCount,
					remainingCount: bundle.remainingCount,
					value: bundle.value,
					saving: bundle.saving,
					completionSaving: bundle.completionSaving,
				},
			}),
		);
		setBusy(false);
		if (!result.ok) {
			setError(result.error);
			return;
		}
		if (go) navigate("/cart");
	};

	return (
		<div className="card mb-8 border border-base-300 bg-base-200">
			<div className="card-body gap-4 p-5">
				<div className="flex flex-wrap items-start justify-between gap-4">
					<div>
						<h2 className="mb-1 text-xs font-semibold uppercase tracking-wider text-base-content/50">
							The bundle
						</h2>
						{allOwned ? (
							<p className="text-sm text-base-content/60">You own every Work in this bundle.</p>
						) : (
							<p className="text-3xl font-bold leading-none tabular-nums">${price}</p>
						)}
						<p className="mt-2 text-sm text-base-content/60">
							{allOwned
								? `${bundle.workCount} ${bundle.workCount === 1 ? "Work" : "Works"}, bought together.`
								: bundle.ownedCount > 0
									? `${bundle.ownedCount} of ${bundle.workCount} Works already yours. The other ${bundle.remainingCount} cost $${bundle.remainingValue} on their own${partialSaving ? `; completing them is $${partialSaving} less` : ""}.`
									: `${bundle.workCount} ${bundle.workCount === 1 ? "Work" : "Works"} for sale on their own, $${bundle.value} together${fullSaving ? `; $${fullSaving} less as a bundle` : ""}.`}
						</p>
					</div>
					{allOwned ? (
						<span className="badge badge-success badge-lg gap-1">
							<CheckIcon className="size-4" /> Owned
						</span>
					) : null}
				</div>

				{allOwned ? null : (
					<p className="text-sm leading-relaxed text-base-content/60">
						Buying the bundle keeps every Work in your Library permanently. A Badge opens a Work
						only while you give it; a purchase keeps it permanently, even if the Badge ends or the
						creator reprices the Work.
					</p>
				)}

				{allOwned ? null : preview ? (
					<p className="text-xs text-base-content/50">
						Previewing as a user: the buy buttons appear to them, not to you.
					</p>
				) : isLoading ? (
					<div className="skeleton h-10 w-full" aria-hidden="true" />
				) : !isAuthenticated ? (
					<div className="grid gap-2 sm:grid-cols-2">
						<Link to={withNextPath("/login", back)} className="btn btn-primary">
							Log in to buy
						</Link>
						<Link to={withNextPath("/signup", back)} className="btn btn-ghost">
							Create a free account
						</Link>
						<p className="text-xs text-base-content/50 sm:col-span-2">
							A bundle's price depends on what your account already owns, so it can only be worked
							out once you sign in.
						</p>
					</div>
				) : (
					<>
						{error && (
							<div className="alert alert-warning text-sm">
								<span>{error}</span>
							</div>
						)}
						<div className="grid gap-2 sm:grid-cols-2">
							{inCart ? (
								<Link to="/cart" className="btn btn-primary">
									<CheckIcon className="size-4" /> In your cart
								</Link>
							) : (
								<button
									type="button"
									className="btn btn-primary"
									disabled={busy}
									onClick={() => void addBundle(true)}
								>
									<BoltIcon className="size-4" /> Buy the bundle
								</button>
							)}
							{inCart ? null : (
								<button
									type="button"
									className="btn btn-outline"
									disabled={busy}
									onClick={() => void addBundle(false)}
								>
									<ShoppingCartIcon className="size-4" /> Add to cart
								</button>
							)}
						</div>
					</>
				)}
			</div>
		</div>
	);
}
