// SPDX-License-Identifier: Apache-2.0
/**
 * The account menu, in the one header both modes share.
 *
 * 🚨 **Signing out is a session action, not a settings task.** With the old header menu gone,
 * the only doors out were cards inside user Account and creator General — so ending a session
 * meant knowing which settings page held it, and the creator page carried a second copy of the
 * same account card for no creator purpose. This restores one compact menu that names the
 * account and holds Profile, Settings and Log out.
 *
 * ⚠️ **A refused sign-out keeps the session.** The auth layer now throws when the server refuses
 * or cannot be reached, and the menu reports that at the button instead of navigating away from
 * a session that still exists on the server.
 */
import { useAuth } from "@anthers/web-shared/auth";
import { displayHandle, profileUrl } from "@anthers/web-shared/profile";
import { Link, useNavigate } from "@anthers/web-shared/router";
import {
	ArrowRightStartOnRectangleIcon,
	Cog6ToothIcon,
	UserCircleIcon,
} from "@heroicons/react/24/outline";
import { useEffect, useRef, useState } from "react";

export default function AccountMenu() {
	const { user, signOut } = useAuth();
	const navigate = useNavigate();
	const [open, setOpen] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const root = useRef<HTMLDivElement>(null);

	useEffect(() => {
		if (!open) return;
		const onPointer = (event: PointerEvent) => {
			if (!root.current?.contains(event.target as Node)) setOpen(false);
		};
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") setOpen(false);
		};
		document.addEventListener("pointerdown", onPointer);
		document.addEventListener("keydown", onKey);
		return () => {
			document.removeEventListener("pointerdown", onPointer);
			document.removeEventListener("keydown", onKey);
		};
	}, [open]);

	if (!user) return null;
	const name = user.displayName || user.handle;

	const logout = async () => {
		setBusy(true);
		setError(null);
		try {
			await signOut();
			navigate("/");
		} catch (err) {
			setError(err instanceof Error ? err.message : "Couldn't sign out. Try again.");
		} finally {
			setBusy(false);
		}
	};

	return (
		<div ref={root} className="relative">
			<button
				type="button"
				aria-haspopup="menu"
				aria-expanded={open}
				aria-label="Your account"
				onClick={() => {
					setError(null);
					setOpen((value) => !value);
				}}
				className="btn btn-ghost btn-sm btn-circle p-0"
			>
				{user.avatar ? (
					<div className="avatar">
						<div className="w-7 rounded-full">
							<img src={user.avatar} alt="" />
						</div>
					</div>
				) : (
					<div className="avatar avatar-placeholder">
						<div
							aria-hidden="true"
							className="w-7 rounded-full bg-base-300 text-base-content text-xs font-semibold flex items-center justify-center"
						>
							<span>{name.charAt(0).toUpperCase()}</span>
						</div>
					</div>
				)}
			</button>

			{open && (
				<div
					role="menu"
					aria-label="Account"
					className="absolute right-0 top-full z-50 mt-2 w-60 overflow-hidden rounded-box border border-base-300 bg-base-100 shadow-xl"
				>
					<div className="border-b border-base-300 px-3 py-2">
						<p className="truncate text-sm font-medium">{name}</p>
						<p className="truncate text-xs text-base-content/50">{displayHandle(user.handle)}</p>
					</div>
					<Link
						role="menuitem"
						to={profileUrl(user.handle)}
						className="flex items-center gap-2 px-3 py-2 text-sm hover:bg-base-200"
						onClick={() => setOpen(false)}
					>
						<UserCircleIcon className="w-4 h-4" />
						Profile
					</Link>
					<Link
						role="menuitem"
						to="/settings"
						className="flex items-center gap-2 px-3 py-2 text-sm hover:bg-base-200"
						onClick={() => setOpen(false)}
					>
						<Cog6ToothIcon className="w-4 h-4" />
						Settings
					</Link>
					<button
						type="button"
						role="menuitem"
						className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-base-200 disabled:opacity-60"
						onClick={() => void logout()}
						disabled={busy}
					>
						<ArrowRightStartOnRectangleIcon className="w-4 h-4" />
						{busy ? "Signing out…" : "Log out"}
					</button>
					{error && (
						<p role="alert" className="px-3 py-2 text-xs text-error">
							{error}
						</p>
					)}
				</div>
			)}
		</div>
	);
}
