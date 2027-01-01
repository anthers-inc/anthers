// SPDX-License-Identifier: Apache-2.0
/**
 * The creator page's custom background: one image layer behind the block grid, with the
 * creator's chosen fit, overlay color and opacity, blur, and image opacity.
 *
 * An image-only background renders nothing when no image is set; the layout document
 * still carries the defaults so the editor controls are always valid.
 */
import type { ProfileBackgroundConfig } from "@anthers/shared/profile-layout";
import { keyToPreview } from "@anthers/web-shared/post/mediaUpload";

function cssUrl(src: string): string {
	return `url("${src.replace(/["\\]/g, "\\$&")}")`;
}

export default function ProfileBackground({ background }: { background: ProfileBackgroundConfig }) {
	if (!background.image) return null;
	const src = keyToPreview(background.image);
	const opacity = Math.max(0, Math.min(100, background.opacity)) / 100;
	const blur = Math.max(0, background.blur);
	const filter = blur > 0 ? `blur(${blur}px)` : undefined;
	// Scaling slightly hides the transparent fringe a blur leaves at the layer's edges.
	const transform = blur > 0 ? "scale(1.06)" : undefined;
	const layerStyle = { opacity, filter, transform };

	return (
		<div
			aria-hidden="true"
			data-testid="profile-background"
			className="pointer-events-none absolute inset-0 -z-10 overflow-hidden"
		>
			{background.mode === "tile" ? (
				<div
					className="absolute inset-0"
					style={{
						backgroundImage: cssUrl(src),
						backgroundRepeat: "repeat",
						backgroundSize: "auto",
						opacity,
						filter,
						transform,
					}}
				/>
			) : background.mode === "fill" ? (
				<img
					src={src}
					alt=""
					className="absolute inset-0 h-full w-full object-cover"
					style={layerStyle}
				/>
			) : background.mode === "fit" ? (
				<img
					src={src}
					alt=""
					className="absolute inset-0 h-full w-full object-contain"
					style={layerStyle}
				/>
			) : (
				<img
					src={src}
					alt=""
					className="absolute inset-0 h-full w-full object-fill"
					style={layerStyle}
				/>
			)}
			{background.overlayOpacity > 0 && (
				<div
					className="absolute inset-0"
					style={{
						backgroundColor: background.overlayColor,
						opacity: background.overlayOpacity / 100,
					}}
				/>
			)}
		</div>
	);
}
