// SPDX-License-Identifier: Apache-2.0
/**
 * The accessibility read view: the caption tracks, said as what a viewer can turn on.
 *
 * Lives apart from `OwnerWorkEditor` so the visitor page can show the summary without
 * downloading the owner's editor.
 */
export default function CaptionsSummary({
	captions,
}: {
	captions: Array<{ label: string | null; language: string }>;
}) {
	if (captions.length === 0) {
		return <p className="text-sm text-base-content/60">No caption tracks yet.</p>;
	}
	return (
		<div className="flex flex-wrap items-center gap-2 text-sm">
			<span className="badge badge-sm badge-ghost mr-2">CC</span>
			<span className="text-base-content/60">
				Closed captions in {captions.map((c) => c.label || c.language).join(", ")}.
			</span>
		</div>
	);
}
