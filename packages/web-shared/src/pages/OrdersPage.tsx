// SPDX-License-Identifier: Apache-2.0
/**
 * Creator Orders — the creator's sales surface.
 *
 * 🚨 **This is the only surface where a creator learns a sale exists.** A physical sale
 * opens a shipment silently at completion; without this page the goods lane sells into
 * nothing, and the ship-by deadline nobody sees is the same as no deadline at all. What
 * each physical card answers is the three questions a packer has: what to send, where to
 * send it, and by when. A digital or service sale sits beside it as the sale it is, with
 * the one action a creator takes on any of them: the refund that is the creator's call
 * (decided 2026-12-15).
 *
 * The state and the clock are the shipment's own (`shipmentState` and `isOverdue` in the API)
 * — this page renders what the server read off the dates rather than working anything out
 * from them, so an order cannot read "in transit" here and something else at the buyer.
 *
 * Marking shipped is the one physical write, and it is deliberately plain: a carrier from
 * the short list (normalized server-side, so a creator's "USPS Ground" still links to
 * USPS) and the tracking number, which is the buyer's only way to follow the parcel.
 * Refunding is a confirmation first, because it moves the creator's own money back to the
 * buyer and cannot be undone.
 */

import { useCallback, useEffect, useState } from "react";
import { creatorUrl } from "../lib/creator";
import { Link } from "../lib/router";
import { client } from "../lib/rpc";

interface OrderAddress {
	line1: string | null;
	line2: string | null;
	city: string | null;
	state: string | null;
	postalCode: string | null;
	country: string | null;
}

interface SellerOrder {
	id: number;
	type: string;
	title: string | null;
	quantity: number;
	options: Array<{ name: string; label: string }> | null;
	amount: string;
	shippingAmount: string;
	creatorEarnings: string;
	purchasedAt: string;
	status: string;
	buyer: { handle: string | null };
	/** Where the parcel goes; null for a sale with nothing to ship. */
	address: OrderAddress | null;
	/** The parcel's clock; null for a sale with nothing to ship. */
	shipment: {
		state: string;
		overdue: boolean;
		carrier: string | null;
		carrierName: string | null;
		trackingNumber: string | null;
		trackingUrl: string | null;
		handlingBusinessDays: number;
		shipByAt: string;
		shippedAt: string | null;
		deliveredAt: string | null;
		complaintWindowEndsAt: string | null;
	} | null;
	complaint: { reason: string; details: string; createdAt: string } | null;
}

const CARRIERS = [
	{ value: "usps", label: "USPS" },
	{ value: "ups", label: "UPS" },
	{ value: "fedex", label: "FedEx" },
	{ value: "dhl", label: "DHL" },
	{ value: "other", label: "Another carrier" },
];

/** The state, in the words a creator acts on rather than the enum's. */
function stateLabel(order: SellerOrder): string {
	if (!order.shipment) return "Sold";
	if (order.complaint) return "A buyer reported a problem";
	switch (order.shipment.state) {
		case "awaiting_shipment":
			return order.shipment.overdue ? "Overdue to ship" : "To ship";
		case "in_transit":
			return "On its way";
		case "delivered":
			return "Delivered";
		default:
			return "Closed";
	}
}

function stateClass(order: SellerOrder): string {
	if (!order.shipment) return "badge-success";
	if (order.complaint) return "badge-error";
	if (order.shipment.state === "awaiting_shipment")
		return order.shipment.overdue ? "badge-warning" : "badge-info";
	if (order.shipment.state === "in_transit") return "badge-info";
	return "badge-success";
}

function dateSentence(iso: string | null): string {
	if (!iso) return "";
	return new Date(iso).toLocaleDateString(undefined, {
		month: "short",
		day: "numeric",
		year: "numeric",
	});
}

function addressLines(address: OrderAddress): string[] {
	return [
		address.line1,
		address.line2,
		[address.city, address.state].filter(Boolean).join(", "),
		address.postalCode,
	].filter((line): line is string => Boolean(line));
}

function ShipForm({ order, onShipped }: { order: SellerOrder; onShipped: () => void }) {
	const [carrier, setCarrier] = useState("usps");
	const [tracking, setTracking] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const submit = async () => {
		setBusy(true);
		setError(null);
		try {
			const res = await client.api.orders[":id"].shipped.$post({
				param: { id: String(order.id) },
				json: { carrier, trackingNumber: tracking.trim() },
			});
			if (!res.ok) {
				const body = (await res.json().catch(() => null)) as { error?: string } | null;
				setError(body?.error ?? "That didn't save.");
				return;
			}
			onShipped();
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="flex flex-col gap-2">
			<div className="flex flex-wrap items-end gap-2">
				<label className="form-control">
					<span className="label-text text-xs text-base-content/60">Carrier</span>
					<select
						aria-label="Carrier"
						className="select select-sm select-bordered"
						value={carrier}
						onChange={(e) => setCarrier(e.target.value)}
					>
						{CARRIERS.map((option) => (
							<option key={option.value} value={option.value}>
								{option.label}
							</option>
						))}
					</select>
				</label>
				<label className="form-control flex-1">
					<span className="label-text text-xs text-base-content/60">Tracking number</span>
					<input
						aria-label="Tracking number"
						className="input input-sm input-bordered w-full"
						value={tracking}
						onChange={(e) => setTracking(e.target.value)}
						placeholder="9400 1118 9995 5555 5555 55"
					/>
				</label>
				<button
					type="button"
					className="btn btn-sm btn-primary"
					disabled={busy || tracking.trim().length === 0}
					onClick={() => void submit()}
				>
					{busy ? "Saving…" : "Mark shipped"}
				</button>
			</div>
			{error && <p className="text-xs text-error">{error}</p>}
		</div>
	);
}

/**
 * The creator's refund of one sale, behind a confirmation because it moves their own money
 * back to the buyer and cannot be undone. The inline confirm mirrors the creator side's
 * other destructive confirmations: state the consequence, then the verb or Cancel.
 */
function Refund({ order, onRefunded }: { order: SellerOrder; onRefunded: () => void }) {
	const [confirming, setConfirming] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const refund = async () => {
		setBusy(true);
		setError(null);
		try {
			const res = await client.api.orders[":id"].refund.$post({
				param: { id: String(order.id) },
			});
			if (!res.ok) {
				const body = (await res.json().catch(() => null)) as { error?: string } | null;
				setError(body?.error ?? "That didn't save.");
				return;
			}
			setConfirming(false);
			onRefunded();
		} finally {
			setBusy(false);
		}
	};

	if (!confirming) {
		return (
			<button
				type="button"
				className="btn btn-sm btn-outline w-fit"
				onClick={() => {
					setError(null);
					setConfirming(true);
				}}
			>
				Refund Order
			</button>
		);
	}

	return (
		<div className="rounded-box border border-warning/40 bg-warning/10 p-3">
			<p className="text-sm">
				The buyer gets their money back, your share of this sale is reversed, and the buyer's
				automatic refund allowance is untouched. This can't be undone.
			</p>
			<div className="mt-3 flex flex-wrap gap-2">
				<button
					type="button"
					className="btn btn-sm btn-warning"
					onClick={() => void refund()}
					disabled={busy}
				>
					{busy ? "Refunding…" : "Refund Order"}
				</button>
				<button
					type="button"
					className="btn btn-sm btn-ghost"
					onClick={() => {
						setConfirming(false);
						setError(null);
					}}
					disabled={busy}
				>
					Cancel
				</button>
			</div>
			{error && (
				<p role="alert" className="mt-2 text-sm text-error">
					{error}
				</p>
			)}
		</div>
	);
}

export default function OrdersPage() {
	const [orders, setOrders] = useState<SellerOrder[] | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);

	const load = useCallback(async () => {
		try {
			const res = await client.api.orders.selling.$get();
			if (!res.ok) {
				setError("Couldn't read your orders.");
				return;
			}
			const body = (await res.json()) as { orders: SellerOrder[] };
			setOrders(body.orders);
		} catch {
			setError("Couldn't read your orders.");
		}
	}, []);

	useEffect(() => {
		void load();
	}, [load]);

	return (
		<div className="mx-auto flex w-full min-w-0 max-w-[1600px] flex-col gap-6 px-4 py-8 sm:px-6">
			<header>
				<h1 className="text-2xl font-bold">Orders</h1>
				<p className="text-sm text-base-content/60">
					Everything people bought from you, newest first. Mark a physical order shipped when it
					leaves; the buyer sees the carrier and the tracking number from then on.
				</p>
			</header>

			{error && (
				<div className="alert alert-error text-sm">
					<span>{error}</span>
				</div>
			)}

			{notice && (
				<div role="status" className="alert alert-success text-sm">
					<span>{notice}</span>
				</div>
			)}

			{orders == null ? (
				<div className="flex justify-center py-10">
					<span className="loading loading-spinner loading-md" />
				</div>
			) : orders.length === 0 ? (
				<div className="card bg-base-200">
					<div className="card-body text-center text-base-content/60">
						<p>No orders yet.</p>
						<p className="text-sm">
							A sale shows up here the moment somebody buys one of your Works.{" "}
							<Link to={creatorUrl("/works")} className="link">
								Manage your Works
							</Link>
						</p>
					</div>
				</div>
			) : (
				<ul className="grid grid-cols-1 gap-4 xl:grid-cols-2">
					{orders.map((order) => {
						const shipped = Boolean(order.shipment?.shippedAt);
						return (
							<li key={order.id} className="card bg-base-200 border border-base-300">
								<div className="card-body gap-3">
									<div className="flex flex-wrap items-start justify-between gap-2">
										<div>
											<h2 className="text-lg font-semibold">{order.title ?? "A good"}</h2>
											{order.shipment ? (
												<p className="text-sm text-base-content/60">
													{order.quantity} ×{" "}
													{order.options?.map((o) => `${o.name}: ${o.label}`).join(" · ") ||
														"as listed"}
												</p>
											) : (
												<p className="text-sm text-base-content/60">
													Bought {dateSentence(order.purchasedAt)}
													{order.buyer.handle ? ` by @${order.buyer.handle}` : ""}
												</p>
											)}
										</div>
										<span className={`badge ${stateClass(order)}`}>{stateLabel(order)}</span>
									</div>

									{order.shipment && order.address && (
										<div className="grid gap-3 sm:grid-cols-2 text-sm">
											<div>
												<p className="text-xs uppercase tracking-wide text-base-content/50">
													Ship to
												</p>
												{addressLines(order.address).length > 0 ? (
													<address className="not-italic leading-snug">
														{addressLines(order.address).map((line) => (
															<span key={line} className="block">
																{line}
															</span>
														))}
													</address>
												) : (
													<p className="text-base-content/50">No address on this order.</p>
												)}
											</div>
											<div className="flex flex-col gap-1">
												<p className="text-xs uppercase tracking-wide text-base-content/50">
													Timing
												</p>
												<p>
													{shipped
														? `Sent ${dateSentence(order.shipment.shippedAt)}`
														: order.shipment.overdue
															? `Should have gone by ${dateSentence(order.shipment.shipByAt)}`
															: `Send by ${dateSentence(order.shipment.shipByAt)}`}
												</p>
												{order.shipment.deliveredAt && (
													<p className="text-base-content/60">
														Delivered {dateSentence(order.shipment.deliveredAt)}
														{order.shipment.complaintWindowEndsAt &&
															` — buyer may report a problem until ${dateSentence(order.shipment.complaintWindowEndsAt)}`}
													</p>
												)}
												{order.shipment.trackingUrl && (
													<a
														href={order.shipment.trackingUrl}
														target="_blank"
														rel="noreferrer"
														className="link text-sm"
													>
														{order.shipment.carrierName || order.shipment.carrier?.toUpperCase()} ·{" "}
														{order.shipment.trackingNumber}
													</a>
												)}
											</div>
										</div>
									)}

									{order.complaint && (
										<div className="alert alert-error text-sm">
											<span>
												The buyer reported: {order.complaint.details || order.complaint.reason}.
												Their share is held until this is settled.
											</span>
										</div>
									)}

									{order.shipment ? (
										!shipped ? (
											<ShipForm order={order} onShipped={() => void load()} />
										) : (
											<p className="text-xs text-base-content/50">
												You'll receive ${order.creatorEarnings} for this order, including the $
												{order.shippingAmount} shipping you charged.
											</p>
										)
									) : (
										<p className="text-xs text-base-content/50">
											You received ${order.creatorEarnings} from this sale.
										</p>
									)}

									<Refund
										order={order}
										onRefunded={() => {
											setNotice("The refund was issued.");
											void load();
										}}
									/>
								</div>
							</li>
						);
					})}
				</ul>
			)}
		</div>
	);
}
