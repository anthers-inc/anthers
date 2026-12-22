// SPDX-License-Identifier: Apache-2.0
/**
 * Render `children` only once the wrapper has come near the viewport.
 *
 * Meant for a heavy below-the-fold section whose own code would otherwise be fetched on
 * every visit to the page. The wrapper keeps its layout box while waiting, so revealing the
 * content does not shift what the reader is looking at.
 */
import { type ReactNode, useEffect, useRef, useState } from "react";

export default function LazyVisible({
	children,
	fallback = null,
	rootMargin = "200px 0px",
	className,
}: {
	children: ReactNode;
	fallback?: ReactNode;
	rootMargin?: string;
	className?: string;
}) {
	const ref = useRef<HTMLDivElement | null>(null);
	const [visible, setVisible] = useState(false);

	useEffect(() => {
		if (visible) return;
		const node = ref.current;
		if (!node) return;
		if (typeof IntersectionObserver === "undefined") {
			setVisible(true);
			return;
		}
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((entry) => entry.isIntersecting)) {
					setVisible(true);
					observer.disconnect();
				}
			},
			{ rootMargin },
		);
		observer.observe(node);
		return () => observer.disconnect();
	}, [rootMargin, visible]);

	return (
		<div ref={ref} className={className}>
			{visible ? children : fallback}
		</div>
	);
}
