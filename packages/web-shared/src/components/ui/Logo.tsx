// SPDX-License-Identifier: Apache-2.0
import onelineDark from "@anthers/brand/logo/web/lockup-oneline-dark.png";
import onelineLight from "@anthers/brand/logo/web/lockup-oneline-light.png";
import stackedDark from "@anthers/brand/logo/web/lockup-stacked-dark.png";
import stackedLight from "@anthers/brand/logo/web/lockup-stacked-light.png";
import taglineDark from "@anthers/brand/logo/web/lockup-tagline-dark.png";
import taglineLight from "@anthers/brand/logo/web/lockup-tagline-light.png";
import { isDarkTheme, useTheme } from "../../lib/theme";

type Variant = "full" | "oneline" | "stacked";

// Each cut ships a light- and dark-background artwork so the mark suits its surface.
const SOURCES: Record<Variant, Record<"light" | "dark", string>> = {
	full: { light: taglineLight, dark: taglineDark },
	oneline: { light: onelineLight, dark: onelineDark },
	stacked: { light: stackedLight, dark: stackedDark },
};

/**
 * The Anthers logo — the orchid spray and bee beside or above the "Anthers" wordmark.
 * Shared by the consumer site and the creator side. Three cuts:
 *   • "full"    — horizontal, with the "Our Creative Garden" tagline; roomy horizontal surfaces.
 *   • "oneline" — horizontal wordmark with no tagline; the compact navbar cut.
 *   • "stacked" — the orchids arched over the wordmark and tagline; the footer, and roomy
 *                 single-purpose surfaces such as a sign-in or onboarding page.
 *
 * useTheme() tracks the live `data-theme` on <html>, so flipping the theme swaps
 * the light/dark artwork instantly (no reload, no flash). The artwork follows the
 * variant only: a family's palette does not recolor the brand mark.
 *
 * The files are `packages/brand/logo/web/`, made from the logo's own exports by
 * `bun run brand:logo` and trimmed to the artwork, so a height utility sizes the logo
 * itself rather than a canvas around it. Size via `className` height utilities — the image
 * keeps its aspect ratio (w-auto + object-contain).
 */
export default function Logo({
	variant = "full",
	className = "h-8",
}: {
	variant?: Variant;
	className?: string;
}) {
	const theme = useTheme();
	return (
		<img
			src={SOURCES[variant][isDarkTheme(theme) ? "dark" : "light"]}
			alt="Anthers"
			className={`w-auto object-contain ${className}`}
		/>
	);
}
