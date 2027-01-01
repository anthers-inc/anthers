// SPDX-License-Identifier: Apache-2.0

import { client } from "@anthers/web-shared/rpc";
import type { Asset } from "@anthers/web-shared/types";
import { ArrowDownTrayIcon, LockClosedIcon } from "@heroicons/react/24/outline";
import { WORK_DETAILS_HEADING_CLASS } from "../work/WorkLayout";

function formatSize(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
	return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

const PLATFORM_LABELS: Record<string, string> = {
	windows: "Windows",
	mac: "macOS",
	linux: "Linux",
	web: "Web",
	android: "Android",
	ios: "iOS",
};

export default function ProjectDownloads({
	assets,
	contentType,
	workId,
	canAccess,
}: {
	assets: Asset[];
	contentType: string;
	workId: number;
	canAccess: boolean;
}) {
	if (assets.length === 0) return null;

	// If the user can't access this Work, show a gated message instead of files.
	if (!canAccess) {
		return (
			<div>
				<h2 className={`${WORK_DETAILS_HEADING_CLASS} mb-4`}>Downloads</h2>
				<div className="card bg-base-200">
					<div className="card-body items-center text-center py-8">
						<LockClosedIcon className="w-8 h-8 text-base-content/40" />
						<p className="text-base-content/60">Purchase this post to access downloads.</p>
					</div>
				</div>
			</div>
		);
	}

	// Group by platform for multi-platform deliverables (games / software).
	const showPlatform = contentType === "game" || contentType === "software";
	const showVersion = assets.some((a) => a.version);
	const grouped = showPlatform
		? assets.reduce<Record<string, Asset[]>>((acc, asset) => {
				const key = asset.platform || "other";
				if (!acc[key]) acc[key] = [];
				acc[key].push(asset);
				return acc;
			}, {})
		: { downloads: assets };

	return (
		<div className="@container/downloads min-w-0">
			<h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-base-content/70">
				Downloads
			</h2>
			<div className="max-w-full overflow-x-auto">
				<table className="table table-sm w-full table-fixed">
					<thead className="text-xs">
						<tr>
							{showPlatform && (
								<th scope="col" className="w-17 whitespace-nowrap px-1 py-1">
									Platform
								</th>
							)}
							<th scope="col" className="px-1 py-1">
								File
							</th>
							<th scope="col" className="w-15 whitespace-nowrap px-1 py-1">
								Size
							</th>
							{showVersion && (
								<th
									scope="col"
									className="w-15 whitespace-nowrap px-1 py-1 @max-sm/downloads:hidden"
								>
									Version
								</th>
							)}
							<th scope="col" className="w-27 px-1 py-1"></th>
						</tr>
					</thead>
					<tbody>
						{Object.entries(grouped).map(([platform, platformAssets]) =>
							platformAssets.map((asset) => (
								<tr key={asset.id}>
									{showPlatform && (
										<td className="px-1 py-1 font-medium">
											<span
												className="block truncate"
												title={PLATFORM_LABELS[platform] ?? platform}
											>
												{PLATFORM_LABELS[platform] ?? platform}
											</span>
										</td>
									)}
									<td className="px-1 py-1">
										<span className="line-clamp-2 leading-4 wrap-anywhere" title={asset.filename}>
											{asset.filename}
										</span>
									</td>
									<td className="whitespace-nowrap px-1 py-1 text-base-content/60">
										<span className="block truncate" title={formatSize(asset.fileSize ?? 0)}>
											{formatSize(asset.fileSize ?? 0)}
										</span>
									</td>
									{showVersion && (
										<td className="whitespace-nowrap px-1 py-1 text-base-content/60 @max-sm/downloads:hidden">
											<span className="block truncate" title={asset.version ?? undefined}>
												{asset.version}
											</span>
										</td>
									)}
									<td className="px-1 py-1">
										<button
											type="button"
											className="btn btn-sm btn-primary px-1.5"
											onClick={async () => {
												try {
													// A grant first. Delivery checks it, it names this one file, and it
													// expires in ten minutes — so it is asked for immediately before the
													// download rather than cached with the page.
													const granted = await client.api.content.works[":id"].grant.$post({
														param: { id: String(workId) },
														json: { assetId: asset.id },
													});
													if (!granted.ok) return;
													const { grant } = await granted.json();

													// Downloads are Work-scoped: the asset belongs to a Work, and the
													// Work carries the gate the endpoint re-checks.
													const res = await client.api.content.works[":id"].assets[
														":assetId"
													].download.$post(
														{ param: { id: String(workId), assetId: String(asset.id) } },
														{ headers: { "X-Anthers-Grant": grant } },
													);
													if (!res.ok) return;
													const data = await res.json();
													window.location.href = data.url;
												} catch {
													// A failed grant or download leaves the page where it is. The stored
													// key is not an address a browser can fetch, and navigating to it
													// would be a bypass dressed as a fallback.
												}
											}}
										>
											<ArrowDownTrayIcon className="w-4 h-4 shrink-0" />
											Download
										</button>
									</td>
								</tr>
							)),
						)}
					</tbody>
				</table>
			</div>
		</div>
	);
}
