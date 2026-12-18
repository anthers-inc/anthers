// SPDX-License-Identifier: Apache-2.0
/**
 * Paying for a cart — **the one checkout, embedded on Anthers' own page** (Parker,
 * 2026-10-03: payments are the one place that cannot be rough around the edges).
 *
 * Since the Work page's inline checkout was retired, this is the ONLY place in the app
 * where `CheckoutElementsProvider` mounts and the only purchase form that exists. Every
 * purchase — a single Work, a five-item cart, a Badge's first Month beside Works —
 * lands here; the flow is one flow, exercised at every count and every kind.
 *
 * The session is created server-side (`POST /cart/checkout`) and confirmed in place
 * with Stripe's Checkout-flavored Payment Element. The billing address is Anthers' own
 * US-only form (`CheckoutBillingAddressBlock`) writing to the session as the buyer types
 * (no address button — see `useSessionBillingAddress`), so Stripe Tax resolves the rate
 * and the buyer sees the tax-inclusive total BEFORE confirming. Nothing here prices
 * anything: the server builds the line items, the tax codes and the transfers; this
 * component reports what they resolved to.
 *
 * 🚨 **The session POST fires once per cart content — never per render.** The first
 * live checkout remounted this whole subtree every time the parent re-rendered, because
 * a fresh id-array identity reached the fetch effect and re-fired it — see
 * `useCartClientSecret` for how the identity is pinned now, by the parent's content
 * key, and the failing case the session remount test exists to keep out.
 *
 * 🚨 **Reliability rules this file owns** (each paid for by the first live checkout,
 * 2026-10-03):
 * - Every failing request surfaces the server's (or Stripe's) own message — no
 *   generic-only banner stands where a specific refusal exists.
 * - No dead ends: a failed session fetch offers a retry in place, without a reload.
 * - Every field autofills (see `UsBillingAddressForm`) — a password manager that
 *   cannot fill the address is a failure, not a quirk.
 *
 * ⭐ **The two dependencies the form waits on start before the session POST finishes,
 * not after it.** The saved billing address (`prefill`, fetched by the page) and
 * Stripe.js (`getStripe()`) are both independent of the client secret, and both used to
 * wait for it — the address element will not mount until the prefill answers, and the
 * elements need the script. The page starts both as soon as there is a cart to check
 * out, so the wait before the buyer can type is the session POST alone rather than the
 * POST plus a fetched address plus a downloaded script.
 */
import { client } from "@anthers/web-shared/rpc";
import {
	CheckoutElementsProvider,
	PaymentElement,
	useCheckoutElements,
} from "@stripe/react-stripe-js/checkout";
import { useCallback, useEffect, useRef, useState } from "react";
import { getStripe } from "../../lib/stripe";
import { useStripeAppearance } from "../../lib/stripeCard";
import CheckoutBillingAddressBlock from "../payments/CheckoutBillingAddressBlock";
import CheckoutShippingAddressBlock from "../payments/CheckoutShippingAddressBlock";
import { formatAddress } from "../payments/UsBillingAddressForm";
import type { SavedPrefill } from "../payments/useSavedBillingAddress";
import {
	mayConfirm,
	sessionTotals,
	sessionTotalsFrom,
	useSessionBillingAddress,
} from "../payments/useSessionBillingAddress";
import { useSessionShippingAddress } from "../payments/useSessionShippingAddress";

interface CartCheckoutProps {
	/**
	 * The cart's CONTENT identity — every line's id, kind-tagged, sorted and joined
	 * (`cartContentKey` in `lib/cart.ts` computes it; the parent derives it once per
	 * cart content). The session POST fires when this changes, and never on identity
	 * churn; the body carries nothing either way (the server buys the account's own
	 * stored cart).
	 */
	contentKey: string;
	/** Server-quoted subtotal, shown until the session's real total resolves. */
	buyerTotal: string;
	/**
	 * The buyer's saved billing address, fetched by the page as soon as there was a cart
	 * to check out (`undefined` while it is still in flight). The address element's mount
	 * waits for it, so starting the read beside the session POST rather than after it
	 * keeps a round trip off the wait before the buyer can type.
	 */
	prefill: SavedPrefill;
	/**
	 * The session's own totals, reported up as they resolve — the tax-inclusive total,
	 * the tax, the rate's percentage and the address it resolved from, nulls before the
	 * address lands. The receipt beside the checkout renders from the quote before they
	 * exist and from them once they do, so the buyer reads one set of numbers that grows
	 * rather than two sets that disagree.
	 */
	onTotals?: (
		totals: {
			buyerTotal: number | null;
			tax: number | null;
			discount: number | null;
			taxPercentage: number | null;
			addressSummary: string | null;
		} | null,
	) => void;
	onComplete: () => void;
	/** True when the cart carries a physical line, so a delivery address is needed. */
	hasPhysical: boolean;
}

function CheckoutForm({
	buyerTotal,
	hasPhysical,
	onComplete,
	onTotals,
	prefill,
}: Omit<CartCheckoutProps, "contentKey">) {
	const checkoutState = useCheckoutElements();
	const billing = useSessionBillingAddress(checkoutState, prefill);
	const shipping = useSessionShippingAddress({ checkoutState, billing, enabled: hasPhysical });
	const [processing, setProcessing] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [succeeded, setSucceeded] = useState(false);

	// Every change of what the session totals goes up to the receipt — including back to
	// null, when the address is edited and the rate re-resolves. The dependency array
	// names the VALUES the totals derive from rather than the session object itself,
	// which `useCheckoutElements` re-renders with a fresh identity on every tick.
	const totals = checkoutState.type === "success" ? sessionTotals(checkoutState.checkout) : null;
	const totalCents =
		checkoutState.type === "success"
			? (checkoutState.checkout.total?.total?.minorUnitsAmount ?? null)
			: null;
	// The exclusive tax, in CENTS — `sessionTotalsFrom` below is the one converter, and
	// its docblock carries why both figures go through it rather than being derived here.
	const taxAmounts =
		checkoutState.type === "success" ? (checkoutState.checkout.taxAmounts ?? null) : null;
	// Any discount the session carries (`discountAmounts` — one promotion code at most,
	// so this is one line or none). The Payment card reads it as its own row.
	const discountCents =
		checkoutState.type === "success"
			? (checkoutState.checkout.discountAmounts?.[0]?.minorUnitsAmount ?? null)
			: null;
	// The resolved rate's percentage and the address it was derived from — what the
	// Payment card's Sales Tax tooltip names as the derivation (Parker, 2026-10-06).
	// `percentage` is absent on a flat-amount rate; the address read is the typed one
	// the hook records as accepted, formatted here so the report needs no second channel.
	const taxPercentage =
		checkoutState.type === "success"
			? (checkoutState.checkout.taxAmounts?.find((t) => !t.inclusive)?.percentage ??
				checkoutState.checkout.taxAmounts?.[0]?.percentage ??
				null)
			: null;
	const acceptedAddress = billing.acceptedAddress;
	const onTotalsStable = useRef(onTotals).current;
	useEffect(() => {
		if (!onTotalsStable) return;
		// Same read as below — one derivation, reported, not two that can drift. 🚨 The
		// tax rides `sessionTotalsFrom` too rather than being derived here: the first pass
		// reported it raw in CENTS while the total was divided, so a $0.48 tax rendered
		// "+$48.00" on the live checkout (2026-10-06). One converter, both figures.
		const reported = sessionTotalsFrom(totalCents, taxAmounts);
		const withContext = {
			...reported,
			discount: discountCents == null ? null : discountCents / 100,
			taxPercentage,
			addressSummary: acceptedAddress ? formatAddress(acceptedAddress) : null,
		};
		onTotalsStable(withContext);
		return () => onTotalsStable(null);
	}, [onTotalsStable, totalCents, taxAmounts, discountCents, taxPercentage, acceptedAddress]);

	const handleSubmit = async (e: React.FormEvent) => {
		e.preventDefault();
		// The address must already be on the session — writing it as the buyer types is
		// what resolved the tax. Confirming without one would charge a total whose rate
		// was never resolved.
		if (checkoutState.type !== "success" || !billing.accepted) return;
		setProcessing(true);
		setError(null);

		try {
			// The session was already created by the provider's client secret fetch — the
			// server built its line items, tax codes and transfers when that happened, so
			// confirming is all that is left. Stripe's own message is shown on failure —
			// "Your card was declined", "insufficient funds" — never a paraphrase.
			const result = await checkoutState.checkout.confirm();
			if (result.type === "error") {
				setError(result.error.message || "Payment failed — please try again.");
				return;
			}

			// The purchases are written `pending` at checkout and flipped by the webhook,
			// so access follows within moments rather than instantly. Say that plainly
			// instead of showing a download link that might 403 for a second.
			setSucceeded(true);
			onComplete();
		} catch (err) {
			setError(
				err instanceof Error && err.message ? err.message : "Payment failed — please try again.",
			);
		} finally {
			setProcessing(false);
		}
	};

	if (succeeded) {
		return (
			<div className="alert alert-success">
				<span>Purchase complete — everything in this cart is yours, in your Library.</span>
			</div>
		);
	}

	if (checkoutState.type === "error") {
		return (
			<div className="alert alert-error text-sm">
				<span>{checkoutState.error.message || "Checkout couldn't load — please try again."}</span>
			</div>
		);
	}

	// 🚨 Two gates, and neither implies the other: Stripe's `canConfirm` tracks the
	// Payment Element, `accepted` is our own record that the session took a US address —
	// and the session's own total is null until the tax lands, so a third read of the
	// truth agrees with both. A buyer cannot confirm past any one of them.
	const canConfirm =
		checkoutState.type === "success" &&
		mayConfirm(checkoutState.checkout.canConfirm, billing.accepted) &&
		(!hasPhysical || shipping.accepted) &&
		totals?.buyerTotal != null;

	return (
		<form onSubmit={handleSubmit} className="space-y-3">
			{/* Anthers' own US-only form, not Stripe's Billing Address Element — the element
			    offers no country allow-list, so this form is US by construction. Address
			    edits resolve the session's tax automatically as they settle — this form's
			    submit is the Pay button and nothing else. */}
			<CheckoutBillingAddressBlock billing={billing} prefill={prefill} />
			{hasPhysical && (
				<CheckoutShippingAddressBlock
					shipping={shipping}
					billingAddress={billing.acceptedAddress}
				/>
			)}
			<div className="rounded-lg border border-base-300 p-3">
				{/* `fields.billingDetails: "never"` because the address above already
				    collected everything AVS would check — asking twice on one screen is
				    the double collection this option exists to prevent, and the card's
				    own AVS check runs against the session's address. */}
				<PaymentElement options={{ fields: { billingDetails: "never" } }} />
			</div>
			<p className="text-xs text-base-content/50">
				Sales tax is calculated from your billing address — the rate varies by location, and Anthers
				sells to US billing addresses at launch.
			</p>
			{error && (
				<div className="alert alert-error text-sm">
					<span>{error}</span>
				</div>
			)}
			<button type="submit" className="btn btn-primary w-full" disabled={!canConfirm || processing}>
				{processing
					? "Processing…"
					: totals?.buyerTotal != null
						? `Pay $${totals.buyerTotal.toFixed(2)}`
						: `Pay $${buyerTotal} + tax`}
			</button>
		</form>
	);
}

/**
 * Fetch the cart's session client secret from the server — exactly once per cart
 * content — and hand back the means to try again.
 *
 * 🚨 **A failure is a state with a Retry button, not a tombstone.** The first live
 * checkout stranded buyers on a skeleton when the session POST refused, and the only
 * road back was a reload — which on the page holding the money reads as "the payment
 * broke". The server's own `{ error }` text renders verbatim, and retrying re-fires
 * the same POST without touching anything else on the page.
 *
 * 🚨 **The POST fires once per cart content, by CONTENT rather than by dependency
 * identity.** The first live checkout keyed this effect on a `workIds` array — a fresh
 * array identity from `items.map(...)` on every render — so the totals-reporting
 * re-render that follows a tax resolution re-fired the POST and remounted the Element
 * tree from scratch: card cleared, address reset, resolved tax discarded. The buyer read
 * that as "the page refreshed and wiped my form". The parent-derived CONTENT key ends
 * that class entirely: the parent may render as often as it likes, and the POST re-fires
 * only when the sorted, kind-tagged contents actually changed (a Badge line added to a
 * cart of Works re-fires it too — the charge is a new one).
 *
 * 🚨 **A cart change must retire the old session and any response still in flight.** The
 * state carries the content key it belongs to, so a render whose key has just changed
 * never hands the old secret to the Elements provider; the effect then starts a new
 * request and a generation guard drops late responses and failures from superseded
 * requests. The same guard runs on unmount.
 */
export function useCartClientSecret(contentKey: string) {
	const [state, setState] = useState<{
		key: string;
		secret: string | null;
		failed: string | null;
		fetching: boolean;
	}>({ key: contentKey, secret: null, failed: null, fetching: true });
	const sentKeyRef = useRef<string | null>(null);
	const generationRef = useRef(0);

	const fetchSecret = useCallback((key: string) => {
		const generation = ++generationRef.current;
		setState({ key, secret: null, failed: null, fetching: true });
		void (async () => {
			try {
				// The body carries nothing: the server buys the account's own stored cart —
				// the same ids this page displayed and the quote priced. A client-named list
				// was the localStorage design's trust; the server-side cart does not accept
				// it, and the empty body is the honest request.
				const res = await client.api.payments.cart.checkout.$post({ json: {} });
				if (generation !== generationRef.current) return;
				if (!res.ok) {
					const body = (await res.json().catch(() => null)) as { error?: string } | null;
					if (generation !== generationRef.current) return;
					setState({
						key,
						secret: null,
						failed: body?.error ?? "Couldn't start checkout — please try again.",
						fetching: false,
					});
					return;
				}
				const checkout = (await res.json()) as unknown as { clientSecret?: string | null };
				if (generation !== generationRef.current) return;
				if (!checkout.clientSecret) {
					setState({
						key,
						secret: null,
						failed: "Couldn't start checkout — please try again.",
						fetching: false,
					});
					return;
				}
				setState({ key, secret: checkout.clientSecret, failed: null, fetching: false });
			} catch {
				if (generation !== generationRef.current) return;
				setState({
					key,
					secret: null,
					failed: "Couldn't reach the payment server — check your connection and try again.",
					fetching: false,
				});
			}
		})();
	}, []);

	useEffect(() => {
		if (sentKeyRef.current === contentKey) return;
		sentKeyRef.current = contentKey;
		fetchSecret(contentKey);
	}, [contentKey, fetchSecret]);

	useEffect(
		() => () => {
			// An answer that outlives the component has nowhere honest to land.
			generationRef.current += 1;
		},
		[],
	);

	// A render whose content key has just changed sees the skeleton, not the previous
	// cart's session, until the effect starts and answers the new request.
	const current =
		state.key === contentKey
			? state
			: { key: contentKey, secret: null, failed: null, fetching: true };
	const retry = useCallback(() => fetchSecret(contentKey), [contentKey, fetchSecret]);

	return {
		secret: current.secret,
		failed: current.failed,
		fetching: current.fetching,
		retry,
	};
}

export default function CartCheckout(props: CartCheckoutProps) {
	const { secret, failed, fetching, retry } = useCartClientSecret(props.contentKey);
	const appearance = useStripeAppearance();
	if (failed) {
		return (
			<div className="alert alert-warning text-sm">
				<span className="block">{failed}</span>
				<button type="button" className="btn btn-outline btn-xs mt-2" onClick={() => void retry()}>
					Try again
				</button>
			</div>
		);
	}
	if (!secret) {
		return fetching ? <div className="skeleton h-64 w-full" aria-hidden="true" /> : null;
	}
	return (
		<CheckoutElementsProvider
			stripe={getStripe()}
			options={{
				clientSecret: secret,
				// The purchase saves the account's payment method and offers the saved
				// card back on the next checkout. The save is the buyer's checkbox; the
				// shared appearance keeps the card on the site's theme rather than Stripe's
				// default blue.
				elementsOptions: {
					appearance,
					savedPaymentMethod: { enableSave: "auto", enableRedisplay: "auto" },
				},
			}}
		>
			<CheckoutForm
				buyerTotal={props.buyerTotal}
				hasPhysical={props.hasPhysical}
				onTotals={props.onTotals}
				onComplete={props.onComplete}
				prefill={props.prefill}
			/>
		</CheckoutElementsProvider>
	);
}
