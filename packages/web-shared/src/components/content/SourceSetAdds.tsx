// SPDX-License-Identifier: Apache-2.0
/**
 * The files a source-set editor is still adding — the ones not on the Work yet.
 *
 * The set editors' shared piece (2026-10-19): `PagedSourceFiles` and `ImageSourceFiles` both
 * hand a pick to `lib/work-uploads`, and this renders what the store is carrying — the file on
 * the wire with its name, size and percent, the files whose bytes are up and waiting for the
 * pick's one attach, the one that failed with its retry, and how many are waiting their turn.
 * It sits below the landed rows, because these files append to the end of the set.
 *
 * ⚠️ **The pick outlives the section that started it.** Leaving the media manager does not
 * stop anything: the store keeps the batch, the section reads it again when it mounts, and the
 * page's unload guard already covers it. Only a cancel stops a file, and only "Stop adding
 * the rest" drops the ones that have not started — the files already uploaded attach all the
 * same.
 *
 * 🚨 **The pick attaches once, so a refused attach is the pick's failure rather than a file's.**
 * The batch's own message and retry sit above the rows, and the per-file buttons step aside
 * while it is showing: one request carried every file, so one retry sends them all again.
 */

import {
	useSetRowBatch,
	useWorkUploads,
	type WorkUpload,
	workUploads,
} from "../../lib/work-uploads";
import { uploadSlotState } from "./media-status";

/** A byte count as a creator reads it, for a row's file size. */
export function humanBytes(bytes: number | null): string {
	if (bytes == null) return "";
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
	if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
	return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function SourceSetAdds({ workId, noun }: { workId: number; noun: "page" | "picture" }) {
	const batch = useSetRowBatch(workId);
	const uploads = useWorkUploads();
	const mine = uploads.filter((u) => u.workId === workId && u.target.kind === "set-row");
	const live = batch ? mine.filter((u) => u.batch?.id === batch.id && u.status !== "done") : [];
	// A failure whose pick is over keeps its row: the error is the only record of why the file
	// is not on the Work, and its retry is still the creator's to take.
	const stranded = mine.filter(
		(u) => u.status === "failed" && (!batch || u.batch?.id !== batch.id),
	);
	if (!batch && stranded.length === 0) return null;

	return (
		<div className="mb-2 flex flex-col gap-2">
			{batch && (
				<div className="flex items-center gap-2 text-xs text-base-content/60">
					<span className="flex-1">
						Adding {noun}s: {batch.uploaded} of {batch.total} uploaded
						{batch.waiting > 0 && `, ${batch.waiting} waiting`}
					</span>
					{!batch.attaching && !batch.error && (
						<button
							type="button"
							className="btn btn-ghost btn-xs"
							onClick={() => workUploads.cancelBatch(batch.id)}
						>
							Stop adding the rest
						</button>
					)}
				</div>
			)}
			{batch?.error && (
				<div className="alert alert-error text-sm">
					<span className="flex-1">{batch.error}</span>
					<button
						type="button"
						className="btn btn-sm"
						onClick={() => workUploads.retryBatch(batch.id)}
					>
						Try again
					</button>
					<button
						type="button"
						className="btn btn-sm btn-ghost"
						onClick={() => workUploads.discardBatch(batch.id)}
					>
						Discard
					</button>
				</div>
			)}
			{live.map((upload) => (
				<AddRow key={upload.id} upload={upload} actions={batch?.error == null} />
			))}
			{stranded.map((upload) => (
				<AddRow key={upload.id} upload={upload} actions />
			))}
		</div>
	);
}

/** One file of a pick: its name, size and percent, with the one action that file has. */
function AddRow({ upload, actions }: { upload: WorkUpload; actions: boolean }) {
	// The pick's per-file words come from the same state machine as the compact slot the
	// media manager and the Works table share, so "Uploading 43%" means one thing.
	const state = uploadSlotState(upload);
	const progressLabel = state ? `${state.label} — ${upload.fileName}` : upload.fileName;
	return (
		<div className="flex flex-col gap-1 rounded-lg bg-base-200 p-2 text-sm">
			<div className="flex items-center gap-2">
				<span className="flex-1 truncate">{upload.fileName}</span>
				<span className="text-xs text-base-content/50">{humanBytes(upload.fileSize)}</span>
				{state && <span className="font-mono text-xs">{state.label}</span>}
				{actions && upload.status === "failed" && (
					<>
						<button
							type="button"
							className="btn btn-ghost btn-xs"
							onClick={() => workUploads.retry(upload.id)}
						>
							Try again
						</button>
						<button
							type="button"
							className="btn btn-ghost btn-xs"
							aria-label={`Skip ${upload.fileName}`}
							onClick={() => workUploads.dismiss(upload.id)}
						>
							Skip
						</button>
					</>
				)}
				{actions && (upload.status === "uploading" || upload.status === "landed") && (
					<button
						type="button"
						className="btn btn-ghost btn-xs"
						aria-label={`Stop ${upload.fileName}`}
						onClick={() => workUploads.cancel(upload.id)}
					>
						Cancel
					</button>
				)}
			</div>
			{upload.status === "failed" ? (
				// A pick's refused attach shows its sentence and retry at the batch above, so
				// a row of that pick does not repeat it (and a screen does not read it twice).
				actions ? (
					<p className="text-xs text-error">{upload.error}</p>
				) : null
			) : (
				<progress
					className="progress progress-primary w-full"
					value={state?.progress ?? undefined}
					max={100}
					aria-label={progressLabel}
				/>
			)}
		</div>
	);
}
