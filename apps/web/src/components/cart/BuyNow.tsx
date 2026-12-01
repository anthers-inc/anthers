// SPDX-License-Identifier: Apache-2.0
/**
 * "Buy Now" on a purchasable Work — add to the cart, then go straight to it.
 *
 * 🚨 **Buy Now never skips the cart's checkout flow; it skips only the dwell.** The
 * purchase is completed exactly where every purchase is completed — the cart page's
 * embedded Checkout (`CartCheckout`) — so there is one address form, one fee receipt,
 * one error surface, and one flow to test. What this button adds is momentum: the
 * single-item cart is now the *primary* flow rather than an edge case, because the
 * Work page's own inline checkout is retired (Parker, 2026-10-03 — "we really just
 * shouldn't have a payment/billing form on the Work page at all").
 *
 * Adding goes through `useCart().add`, the same mechanism "Add to cart" uses — a
 * second cart would be a second truth about what the buyer means to buy.
 */
import { useNavigate } from "@anthers/web-shared/router";
import { BoltIcon } from "@heroicons/react/24/outline";
import { useState } from "react";
import { useCart } from "@/lib/cart";

interface BuyNowProps {
	workId: number;
	slug: string;
	title: string;
	price: string;
	creatorHandle: string;
	thumbnail?: string | null;
}

export default function BuyNow(props: BuyNowProps) {
	const { add } = useCart();
	const navigate = useNavigate();
	const [error, setError] = useState<string | null>(null);

	return (
		<div className="w-full">
			<button
				type="button"
				className="btn btn-primary w-full"
				onClick={() => {
					// Replace-clash handling is the cart's own behavior (the server's in
					// server mode, the hook's in scratch mode): a cart held across creators is
					// replaced, and Add to-cart's own notice explains it when the buyer looks.
					// Here the cart page is where they're about to be. The add is awaited in
					// server mode so navigation lands on the cart the server actually holds —
					// navigating first would race the POST the page's own GET then answers.
					// A refusal stops the trip and says why in place.
					setError(null);
					void Promise.resolve(
						add({
							kind: "work",
							workId: props.workId,
							slug: props.slug,
							title: props.title,
							price: props.price,
							creatorHandle: props.creatorHandle,
							thumbnail: props.thumbnail ?? null,
						}),
					).then((result) => {
						if (!result.ok) {
							setError(result.error);
							return;
						}
						navigate("/cart");
					});
				}}
			>
				<BoltIcon className="w-4 h-4" /> Buy Now
			</button>
			{error && <p className="mt-1 text-xs text-error">{error}</p>}
		</div>
	);
}
