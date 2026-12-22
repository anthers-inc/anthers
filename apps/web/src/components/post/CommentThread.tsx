// SPDX-License-Identifier: Apache-2.0
/**
 * The comment thread under a post, with the replies under each comment.
 *
 * 🚨 **Only posts have comments.** A Work takes no comments and no votes, because a review is
 * the only feedback a Work accepts (Parker, 2026-09-13).
 *
 * ⭐ **A reply is a comment whose subject is another comment**, and the thread arrives flat and
 * already in reading order, so this groups each reply under the comment it answers and keeps the
 * order it was given. Nothing here ranks anything; `shapeThread` on the server does.
 *
 * ⚠️ **Nesting stops indenting at `MAX_INDENT`, and deeper replies line up at that level**, each
 * naming who it answers. Indenting without limit runs a long exchange off a phone's width, and
 * the reply chain is still honest because every reply still sits under what it answers.
 */
import { useAuth } from "@anthers/web-shared/auth";
import { SpoilerText } from "@anthers/web-shared/post/Spoiler";
import {
	INTERACTION_PERMISSION_HINT,
	useInteractionPermissionMissing,
} from "@anthers/web-shared/publishing";
import { client } from "@anthers/web-shared/rpc";
import type { Comment, ThreadComment } from "@anthers/web-shared/types";
import Collapse from "@anthers/web-shared/ui/Collapse";
import { FlagIcon } from "@heroicons/react/24/outline";
import {
	createContext,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import ReportDialog from "../ui/ReportDialog";
import StickerBar from "./StickerBar";
import StickerChooser, { givePendingSticker } from "./StickerChooser";
import VoteControl from "./VoteControl";

/** How many levels of reply indent before deeper replies line up at the last one. */
export const MAX_INDENT = 3;

/**
 * The one place a commenter learns the convention. A comment is a plain-text field, so
 * there is no toolbar for the post editor's Spoiler button to live on — the markup is the
 * affordance, and the empty field is where it is invisible until it is said.
 */
const SPOILER_HINT = "Wrap text in || to hide it as a spoiler.";

interface CommentThreadProps {
	/** `id` is what a Sticker on a new comment resolves its recipient from. */
	subject: { kind: "post"; slug: string; id: number };
}

interface ThreadState {
	isAuthenticated: boolean;
	repliesTo: (id: number) => ThreadComment[];
	byId: Map<number, ThreadComment>;
	replyingTo: number | null;
	setReplyingTo: (id: number | null) => void;
	/** Comments that landed after the first load, so their rows play one entrance beat. */
	freshIds: Set<number>;
	/** Answers the new reply's id, or null when it was refused. */
	submitReply: (replyTo: number, body: string) => Promise<number | null>;
	report: (target: { id: number; label: string }) => void;
}

const ThreadContext = createContext<ThreadState | null>(null);

function useThread(): ThreadState {
	const state = useContext(ThreadContext);
	if (!state) throw new Error("A comment row must be inside a CommentThread");
	return state;
}

/**
 * The name a comment is shown under.
 *
 * 🚨 A tombstone — `handle` null — is an author who deleted their account, and the comment
 * stayed so the thread still reads. Says only WHO, never WHY: a removal by moderation is a
 * `RemovedComment` and is drawn as one, and conflating them would tell users a user deleted
 * something they did not.
 */
function authorOf(comment: Comment): string {
	return comment.handle ?? "deleted by user";
}

export default function CommentThread({ subject }: CommentThreadProps) {
	const { isAuthenticated } = useAuth();
	const [comments, setComments] = useState<ThreadComment[]>([]);
	const [nextCursor, setNextCursor] = useState<string | null>(null);
	const [loadingMore, setLoadingMore] = useState(false);
	const [body, setBody] = useState("");
	const [submitting, setSubmitting] = useState(false);
	const [reporting, setReporting] = useState<{ id: number; label: string } | null>(null);
	const [replyingTo, setReplyingTo] = useState<number | null>(null);
	const [stickerKey, setStickerKey] = useState<string | null>(null);
	const [stickerProblem, setStickerProblem] = useState<string | null>(null);
	const knownIds = useRef<Set<number> | null>(null);
	const [freshIds, setFreshIds] = useState<Set<number>>(() => new Set());

	const key = subject.slug;

	const fetchComments = useCallback(async () => {
		const res = await client.api.content.posts[":slug"].comments.$get({
			param: { slug: key },
			query: {},
		});
		if (!res.ok) return;
		const data = (await res.json()) as unknown as {
			comments: ThreadComment[];
			nextCursor?: string | null;
		};
		const next = data.comments ?? [];
		const known = knownIds.current;
		if (known !== null) {
			const added = next.filter((comment) => !known.has(comment.id)).map((comment) => comment.id);
			if (added.length > 0) {
				setFreshIds((current) => {
					const copy = new Set(current);
					for (const id of added) copy.add(id);
					return copy;
				});
			}
		}
		knownIds.current = new Set(next.map((comment) => comment.id));
		setComments(next);
		setNextCursor(data.nextCursor ?? null);
	}, [key]);

	const loadMoreComments = useCallback(async () => {
		if (!nextCursor || loadingMore) return;
		setLoadingMore(true);
		try {
			const res = await client.api.content.posts[":slug"].comments.$get({
				param: { slug: key },
				query: { cursor: nextCursor },
			});
			if (!res.ok) return;
			const data = (await res.json()) as unknown as {
				comments: ThreadComment[];
				nextCursor?: string | null;
			};
			const incoming = data.comments ?? [];
			setComments((current) => {
				const seen = new Set(current.map((comment) => comment.id));
				return [...current, ...incoming.filter((comment) => !seen.has(comment.id))];
			});
			setNextCursor(data.nextCursor ?? null);
		} finally {
			setLoadingMore(false);
		}
	}, [key, nextCursor, loadingMore]);

	useEffect(() => {
		fetchComments().catch(() => {});
	}, [fetchComments]);

	// A new row's entrance is one short beat; clear the mark afterwards so a later remount
	// (folding and unfolding a branch) does not replay it.
	useEffect(() => {
		if (freshIds.size === 0) return;
		const timer = window.setTimeout(() => setFreshIds(new Set()), 400);
		return () => window.clearTimeout(timer);
	}, [freshIds]);

	const submit = async (e: React.FormEvent) => {
		e.preventDefault();
		if (!body.trim()) return;
		setSubmitting(true);
		try {
			const res = await client.api.content.posts[":slug"].comments.$post({
				param: { slug: key },
				json: { body: body.trim() },
			});
			if (res.ok) {
				const { comment } = (await res.json()) as { comment: { id: number } };
				// The Sticker rides the comment that was just written: its id is the subject,
				// and a failure here is reported without taking the words back.
				if (stickerKey) {
					setStickerProblem(await givePendingSticker("comment", comment.id, stickerKey));
					setStickerKey(null);
				}
				setBody("");
				await fetchComments();
			}
		} finally {
			setSubmitting(false);
		}
	};

	const submitReply = useCallback(
		async (replyTo: number, text: string) => {
			const res = await client.api.content.posts[":slug"].comments.$post({
				param: { slug: key },
				json: { body: text, replyTo },
			});
			// A refusal means the comment went while the reply was being written — removed, or
			// out of this user's view. Reloading shows the thread as it now stands.
			await fetchComments();
			if (!res.ok) return null;
			setReplyingTo(null);
			return ((await res.json()) as { comment: { id: number } }).comment.id;
		},
		[key, fetchComments],
	);

	const thread = useMemo(() => {
		const byId = new Map(comments.map((c) => [c.id, c]));
		const replies = new Map<number, ThreadComment[]>();
		const top: ThreadComment[] = [];
		for (const c of comments) {
			if (c.subjectType !== "comment") {
				top.push(c);
				continue;
			}
			const list = replies.get(c.subjectId);
			if (list) list.push(c);
			else replies.set(c.subjectId, [c]);
		}
		return { byId, top, repliesTo: (id: number) => replies.get(id) ?? [] };
	}, [comments]);

	// Gaps are not comments, so they are not counted as any.
	const count = comments.filter((c) => !c.removed).length;

	// A comment is a record in the commenter's own repository; the banner explains, and the form
	// says so rather than accepting words the server will refuse.
	const permissionMissing = useInteractionPermissionMissing(isAuthenticated) === true;

	const state: ThreadState = {
		isAuthenticated,
		repliesTo: thread.repliesTo,
		byId: thread.byId,
		replyingTo,
		setReplyingTo,
		freshIds,
		submitReply,
		report: setReporting,
	};

	return (
		// No top border of its own: the post renders as one bordered card, and the edge
		// under it is already the boundary this thread used to draw.
		//
		// ⚠️ **`id="comments"` is a link target, not decoration** — a "commented on your
		// post" notification addresses `#comments` (`services/activity-notify.ts`), and a
		// fragment nothing renders is a link that lands at the top of the page and looks
		// like it worked. `scroll-mt-20` keeps the heading clear of the sticky header,
		// the same offset every comment row below carries.
		<div id="comments" className="pt-6 scroll-mt-20">
			<h2 className="text-xl font-bold mb-4">Comments ({count})</h2>

			{isAuthenticated && (
				<form onSubmit={submit} className="mb-6">
					<textarea
						className="textarea textarea-bordered w-full"
						placeholder={`Write a comment... ${SPOILER_HINT}`}
						rows={3}
						value={body}
						onChange={(e) => setBody(e.target.value)}
						disabled={permissionMissing}
					/>
					{permissionMissing && (
						<p className="text-xs text-warning mt-1">{INTERACTION_PERMISSION_HINT}</p>
					)}
					<div className="flex flex-wrap items-center gap-2 mt-2">
						<button
							type="submit"
							className="btn btn-primary btn-sm"
							disabled={submitting || !body.trim() || permissionMissing}
						>
							{submitting ? (
								<span className="loading loading-spinner loading-sm" />
							) : (
								"Post comment"
							)}
						</button>
						<StickerChooser
							value={stickerKey}
							onChange={setStickerKey}
							label="your comment"
							recipientOf={{ subjectType: "post", subjectId: subject.id }}
						/>
					</div>
					{stickerProblem && (
						<p className="text-xs text-error mt-1" role="alert">
							Your comment is posted, but the Sticker could not be given: {stickerProblem}
						</p>
					)}
				</form>
			)}

			{thread.top.length === 0 ? (
				<p className="text-base-content/50 text-sm">
					No comments yet. {isAuthenticated ? "Be the first!" : "Log in to comment."}
				</p>
			) : (
				<ThreadContext.Provider value={state}>
					<div className="flex flex-col gap-4">
						{thread.top.map((comment) => (
							<ThreadBranch key={comment.id} entry={comment} depth={0} />
						))}
					</div>
					{nextCursor && (
						<div className="mt-4 flex justify-center">
							<button
								type="button"
								className="btn btn-outline btn-sm"
								onClick={() => void loadMoreComments()}
								disabled={loadingMore}
							>
								{loadingMore ? "Loading…" : "Load more comments"}
							</button>
						</div>
					)}
				</ThreadContext.Provider>
			)}

			<ReportDialog
				subject={
					reporting !== null ? { type: "comment", id: reporting.id, label: reporting.label } : null
				}
				onClose={() => setReporting(null)}
			/>
		</div>
	);
}

/** How many replies sit beneath a comment at every depth, counted without recursion. */
function countReplies(id: number, repliesTo: (id: number) => ThreadComment[]): number {
	let n = 0;
	const pending = [...repliesTo(id)];
	while (pending.length > 0) {
		const next = pending.pop() as ThreadComment;
		if (!next.removed) n++;
		pending.push(...repliesTo(next.id));
	}
	return n;
}

/**
 * One comment and everything beneath it.
 *
 * 🚨 **Collapsed is neither removed nor deleted, and it must not be drawn like either.** A
 * removal is a gap with no text, and a tombstone is an author who left. This is a comment
 * users pushed below the threshold: it is still here, it says why it is folded, and anyone
 * can open it. Drawing it like a removal would have Anthers telling people a moderator acted
 * when the crowd did. Folding it folds its replies with it, the way a closed branch does.
 *
 * ⭐ **Opening it is per-user and not remembered.** Unfolding is a decision about this
 * comment right now, not a setting — and a "show me collapsed comments" preference is a
 * different feature with a different argument behind it.
 */
function ThreadBranch({ entry, depth }: { entry: ThreadComment; depth: number }) {
	const { repliesTo, freshIds } = useThread();
	const [folded, setFolded] = useState(!entry.removed && entry.collapsed);
	const replies = repliesTo(entry.id);
	const isReply = depth > 0;
	const hidden = countReplies(entry.id, repliesTo);

	// Past the last indent a reply lines up with the one it answers, so it has to say who that is.
	const answering = depth > MAX_INDENT ? <ReplyingTo subjectId={entry.subjectId} /> : null;

	const branch = (
		<>
			{answering}
			{entry.removed ? (
				<RemovedRow isReply={isReply} />
			) : (
				<CommentRow comment={entry} isReply={isReply} fresh={freshIds.has(entry.id)} />
			)}
			{replies.length > 0 && (
				<div
					className={
						depth < MAX_INDENT
							? "mt-3 ml-4 pl-3 border-l border-base-300 flex flex-col gap-3"
							: "mt-3 flex flex-col gap-3"
					}
				>
					{replies.map((reply) => (
						<ThreadBranch key={reply.id} entry={reply} depth={depth + 1} />
					))}
				</div>
			)}
		</>
	);

	if (entry.removed) return <div>{branch}</div>;

	return (
		<div>
			{entry.collapsed && (
				<Collapse open={folded}>
					<div className="flex flex-wrap items-center gap-2 text-sm text-base-content/45">
						<button
							type="button"
							className="link link-hover"
							onClick={() => setFolded(false)}
							aria-expanded={false}
						>
							Show {isReply ? "reply" : "comment"}
						</button>
						{/* Says who did it. "Heavily downvoted" is the crowd; a moderator's removal is a
						    different row that says so. */}
						<span className="text-xs">
							collapsed — heavily downvoted ({authorOf(entry)})
							{hidden > 0 && `, with ${hidden} ${hidden === 1 ? "reply" : "replies"}`}
						</span>
					</div>
				</Collapse>
			)}
			<Collapse open={!folded}>{branch}</Collapse>
		</div>
	);
}

/** The line above a reply that has run out of indent, naming the comment it answers. */
function ReplyingTo({ subjectId }: { subjectId: number }) {
	const { byId } = useThread();
	const parent = byId.get(subjectId);
	const name = !parent ? "a comment" : parent.removed ? "a removed comment" : authorOf(parent);
	return <p className="text-xs text-base-content/45 mb-1">Replying to {name}</p>;
}

/**
 * The place a removed comment was, kept because its replies are still shown.
 *
 * 🚨 **It says moderation removed it, and nothing else.** There is no author and no text to
 * show, because the server sends neither, and it must never read like a tombstone: an author
 * who deleted their account did something, and this author did not.
 */
function RemovedRow({ isReply }: { isReply: boolean }) {
	return (
		<p className="text-sm italic text-base-content/45">
			This {isReply ? "reply" : "comment"} was removed by moderation.
		</p>
	);
}

function CommentRow({
	comment,
	isReply,
	fresh,
}: {
	comment: Comment;
	isReply: boolean;
	fresh: boolean;
}) {
	const { isAuthenticated, replyingTo, setReplyingTo, report } = useThread();
	const author = authorOf(comment);
	const noun = isReply ? "reply" : "comment";
	const replying = replyingTo === comment.id;

	return (
		// The anchor the notification links point at. On the row itself, so a reply's
		// anchor lands on its own row in the thread rather than on the page top.
		<div
			id={`comment-${comment.id}`}
			className={`flex gap-3 scroll-mt-20 ${fresh ? "animate-tick" : ""}`}
		>
			{comment.avatar ? (
				<img
					loading="lazy"
					decoding="async"
					src={comment.avatar}
					alt={author}
					className="w-8 h-8 rounded-full object-cover flex-shrink-0"
				/>
			) : (
				<div className="w-8 h-8 rounded-full bg-base-300 flex items-center justify-center text-xs font-bold flex-shrink-0">
					{author.charAt(0).toUpperCase()}
				</div>
			)}
			<div className="flex-1 min-w-0">
				<div className="flex items-center gap-2 text-sm">
					<span className="font-medium">{author}</span>
					<span className="text-base-content/40 text-xs">
						{new Date(comment.createdAt).toLocaleDateString()}
					</span>
					{/* Reporting needs a session — there's nobody to hold accountable for an
					    anonymous report, and the one-per-person rule that keeps the queue
					    honest needs a person to count. */}
					{isAuthenticated && (
						<button
							type="button"
							className="ml-auto text-base-content/30 hover:text-base-content/70"
							onClick={() => report({ id: comment.id, label: `this ${noun}` })}
							title={`Report this ${noun}`}
							aria-label={`Report ${author}'s ${noun}`}
						>
							<FlagIcon className="w-3.5 h-3.5" />
						</button>
					)}
				</div>
				{/* The body's text in full, with the returns the person typed kept — a break
				    is what they pressed, and no spacing is added between paragraphs (replies
				    render here too, through the same row). A spoiler in the text is hidden
				    behind its own reveal until the user asks for it. */}
				<p className="text-sm mt-1 break-words whitespace-pre-line">
					<SpoilerText text={comment.body} />
				</p>
				<div className="mt-1.5 flex items-center gap-3">
					<VoteControl
						subjectType="comment"
						subjectId={comment.id}
						score={comment.score}
						userVote={comment.userVote}
						up={comment.up}
						down={comment.down}
						label={`${author}'s ${noun}`}
					/>
					{isAuthenticated && (
						<StickerBar
							subjectType="comment"
							subjectId={comment.id}
							label={`${author}'s ${noun}`}
						/>
					)}
					{isAuthenticated && (
						<button
							type="button"
							className="link link-hover text-xs text-base-content/60"
							onClick={() => setReplyingTo(replying ? null : comment.id)}
							aria-expanded={replying}
							aria-label={`Reply to ${author}'s ${noun}`}
						>
							Reply
						</button>
					)}
					{/* The comment's own record, open on the network beside the thread (the
					    widening task, 2026-10-10) — the record is public, and a comment carries
					    a link the way the thing it comments on does. */}
					{comment.recordUrl && (
						<a
							href={comment.recordUrl}
							target="_blank"
							rel="noreferrer"
							className="link link-hover text-xs text-base-content/40"
						>
							View the record
						</a>
					)}
				</div>
				{isAuthenticated && (
					<Collapse open={replying}>
						<ReplyForm replyTo={comment.id} author={author} open={replying} />
					</Collapse>
				)}
			</div>
		</div>
	);
}

function ReplyForm({ replyTo, author, open }: { replyTo: number; author: string; open: boolean }) {
	const { setReplyingTo, submitReply } = useThread();
	const permissionMissing = useInteractionPermissionMissing(true) === true;
	const [body, setBody] = useState("");
	const [submitting, setSubmitting] = useState(false);
	const [refused, setRefused] = useState(false);
	const [stickerKey, setStickerKey] = useState<string | null>(null);
	const [stickerProblem, setStickerProblem] = useState<string | null>(null);
	const field = useRef<HTMLTextAreaElement>(null);

	// Opening the form is asking to type, so the cursor goes where the words go. The form
	// stays mounted under Collapse, so the draft survives a close and reopening refocuses.
	useEffect(() => {
		if (open) field.current?.focus();
	}, [open]);

	const submit = async (e: React.FormEvent) => {
		e.preventDefault();
		if (!body.trim()) return;
		setSubmitting(true);
		setRefused(false);
		try {
			const replyId = await submitReply(replyTo, body.trim());
			if (replyId === null) {
				setRefused(true);
				return;
			}
			setBody("");
			if (stickerKey) {
				setStickerProblem(await givePendingSticker("comment", replyId, stickerKey));
				setStickerKey(null);
			}
		} finally {
			setSubmitting(false);
		}
	};

	return (
		<form onSubmit={submit} className="mt-2">
			<textarea
				ref={field}
				className="textarea textarea-bordered textarea-sm w-full"
				placeholder={`Reply to ${author}... ${SPOILER_HINT}`}
				aria-label={`Reply to ${author}`}
				rows={2}
				value={body}
				onChange={(e) => setBody(e.target.value)}
			/>
			{refused && (
				<p className="text-xs text-error mt-1" role="alert">
					This comment can no longer be replied to.
				</p>
			)}
			{permissionMissing && (
				<p className="text-xs text-warning mt-1">{INTERACTION_PERMISSION_HINT}</p>
			)}
			<div className="flex flex-wrap items-center gap-2 mt-2">
				<button
					type="submit"
					className="btn btn-primary btn-xs"
					disabled={submitting || !body.trim() || permissionMissing}
				>
					{submitting ? <span className="loading loading-spinner loading-xs" /> : "Post reply"}
				</button>
				<StickerChooser
					value={stickerKey}
					onChange={setStickerKey}
					label="your reply"
					recipientOf={{ subjectType: "comment", subjectId: replyTo }}
				/>
				<button type="button" className="btn btn-ghost btn-xs" onClick={() => setReplyingTo(null)}>
					Cancel
				</button>
			</div>
			{stickerProblem && (
				<p className="text-xs text-error mt-1" role="alert">
					Your reply is posted, but the Sticker could not be given: {stickerProblem}
				</p>
			)}
		</form>
	);
}
