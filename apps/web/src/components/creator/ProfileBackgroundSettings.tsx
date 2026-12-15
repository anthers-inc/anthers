// SPDX-License-Identifier: Apache-2.0
/**
 * The background controls inside the page editor: upload or replace the image, choose how
 * it fits, and set the overlay color and opacity, blur and image opacity. Every control
 * updates the page's open draft; nothing is persisted until Save Changes.
 */
import {
	defaultProfileBackground,
	PROFILE_BACKGROUND_MAX_BLUR,
	PROFILE_BACKGROUND_MODE_LABELS,
	PROFILE_BACKGROUND_MODES,
	type ProfileBackgroundMode,
	type ProfileLayoutDocument,
	updateProfileBackground,
} from "@anthers/shared/profile-layout";
import { uploadImageFile } from "@anthers/web-shared/post/mediaUpload";
import { ArrowUpTrayIcon, TrashIcon } from "@heroicons/react/24/outline";
import { useRef, useState } from "react";
import ProfileBackground from "./ProfileBackground";

function OpacityOutput({ value }: { value: number }) {
	return <span className="tabular-nums text-base-content/60">{value}%</span>;
}

export default function ProfileBackgroundSettings({
	layout,
	onChange,
}: {
	layout: ProfileLayoutDocument;
	onChange: (next: ProfileLayoutDocument) => void;
}) {
	const background = layout.background;
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const fileInput = useRef<HTMLInputElement>(null);

	const update = (patch: Parameters<typeof updateProfileBackground>[1]) =>
		onChange(updateProfileBackground(layout, patch));

	const pickFile = async (file: File) => {
		setBusy(true);
		setError(null);
		try {
			const uploaded = await uploadImageFile(file, "background");
			update({ image: uploaded.url });
		} catch (err) {
			setError(err instanceof Error ? err.message : "That background didn't upload. Try it again.");
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="grid gap-4">
			<div
				className="relative isolate h-44 w-full overflow-hidden rounded-box border border-base-300 bg-base-200"
				data-testid="profile-background-preview"
			>
				<ProfileBackground background={background} />
				{!background.image && (
					<div className="flex h-full items-center justify-center text-xs text-base-content/50">
						No background image yet
					</div>
				)}
			</div>

			<input
				ref={fileInput}
				type="file"
				accept="image/*"
				aria-label="Upload background image"
				className="hidden"
				onChange={(event) => {
					const file = event.target.files?.[0];
					event.target.value = "";
					if (file) void pickFile(file);
				}}
			/>

			<div className="flex flex-wrap items-center gap-2">
				<button
					type="button"
					className="btn btn-sm"
					disabled={busy}
					onClick={() => fileInput.current?.click()}
				>
					<ArrowUpTrayIcon className="h-4 w-4" aria-hidden="true" />
					{busy ? "Uploading…" : background.image ? "Change Image" : "Upload Image"}
				</button>
				{background.image && (
					<button
						type="button"
						className="btn btn-ghost btn-sm text-error"
						disabled={busy}
						onClick={() => update({ image: null })}
					>
						<TrashIcon className="h-4 w-4" aria-hidden="true" />
						Remove Image
					</button>
				)}
				<button
					type="button"
					className="btn btn-ghost btn-sm"
					disabled={busy}
					onClick={() => onChange(updateProfileBackground(layout, defaultProfileBackground()))}
				>
					Reset Background
				</button>
			</div>
			{error && (
				<p role="alert" className="text-sm text-error">
					{error}
				</p>
			)}

			<div className="grid gap-4 sm:grid-cols-2">
				<label className="flex flex-col gap-1 text-xs font-semibold text-base-content/70">
					Image Fit
					<select
						className="select select-sm w-full"
						value={background.mode}
						onChange={(event) => update({ mode: event.target.value as ProfileBackgroundMode })}
					>
						{PROFILE_BACKGROUND_MODES.map((mode) => (
							<option key={mode} value={mode}>
								{PROFILE_BACKGROUND_MODE_LABELS[mode]}
							</option>
						))}
					</select>
				</label>

				<label className="flex flex-col gap-1 text-xs font-semibold text-base-content/70">
					Overlay Color
					<div className="flex items-center gap-2">
						<input
							type="color"
							aria-label="Overlay Color"
							className="h-8 w-12 cursor-pointer rounded border border-base-300 bg-base-100"
							value={background.overlayColor}
							onChange={(event) => update({ overlayColor: event.target.value })}
						/>
						<span className="font-mono text-xs font-normal text-base-content/60">
							{background.overlayColor}
						</span>
					</div>
				</label>

				<label className="flex flex-col gap-1 text-xs font-semibold text-base-content/70">
					<span className="flex items-center justify-between gap-2">
						Overlay Opacity
						<OpacityOutput value={background.overlayOpacity} />
					</span>
					<input
						type="range"
						min={0}
						max={100}
						step={1}
						className="range range-xs"
						value={background.overlayOpacity}
						onChange={(event) => update({ overlayOpacity: Number(event.target.value) })}
					/>
				</label>

				<label className="flex flex-col gap-1 text-xs font-semibold text-base-content/70">
					<span className="flex items-center justify-between gap-2">
						Image Opacity
						<OpacityOutput value={background.opacity} />
					</span>
					<input
						type="range"
						min={0}
						max={100}
						step={1}
						className="range range-xs"
						value={background.opacity}
						onChange={(event) => update({ opacity: Number(event.target.value) })}
					/>
				</label>

				<label className="flex flex-col gap-1 text-xs font-semibold text-base-content/70 sm:col-span-2">
					<span className="flex items-center justify-between gap-2">
						Blur
						<span className="tabular-nums text-base-content/60">{background.blur} px</span>
					</span>
					<input
						type="range"
						min={0}
						max={PROFILE_BACKGROUND_MAX_BLUR}
						step={1}
						className="range range-xs"
						value={background.blur}
						onChange={(event) => update({ blur: Number(event.target.value) })}
					/>
				</label>
			</div>

			<p className="text-xs text-base-content/60">
				Background changes apply when you save the page.
			</p>
		</div>
	);
}
