// SPDX-License-Identifier: Apache-2.0
/**
 * Retrying a record sync or removal through a PDS hiccup instead of dropping it.
 *
 * Two places decide whether a brief outage is ridden out or dropped: what the services do
 * when `writerForAccount` cannot open a writer, and how long pg-boss keeps retrying before it
 * gives up. Both are pure here — no database and no network.
 */
import { describe, expect, it } from "bun:test";
import { CRON_SCHEDULES, JOB_OPTIONS, QUEUES, toBossSendOptions } from "../jobs/queue";
import { removeAtprotoRecord } from "../services/atproto-record-removal";
import { RepoAuthError, type RepoWriter } from "../services/atproto-repo";
import { isRetryableWriterMiss } from "../services/repo-writer";

const URI = "at://did:plc:example123/org.anthers.comment/abc";

function writerThat(throws?: Error): RepoWriter & { deleted: number } {
	const w = {
		did: "did:plc:example123",
		deleted: 0,
		async createRecord() {
			throw new Error("unused");
		},
		async putRecord() {
			throw new Error("unused");
		},
		async deleteRecord() {
			w.deleted += 1;
			if (throws) throw throws;
		},
	};
	return w;
}

describe("writer-miss reasons that must be retried rather than skipped", () => {
	it("names only the two server-unreachable reasons as retryable", () => {
		expect(isRetryableWriterMiss("session_unusable")).toBe(true);
		expect(isRetryableWriterMiss("node_unreachable")).toBe(true);
		for (const reason of [
			"not_granted",
			"grant_lost",
			"authorization_lost",
			"off_network",
			"no_identity",
			"no_node",
		] as const) {
			expect(isRetryableWriterMiss(reason)).toBe(false);
		}
	});
});

describe("removing a record from a server having a hiccup", () => {
	it("fails so the job retries when the authorization server cannot be reached", async () => {
		for (const reason of ["session_unusable", "node_unreachable"] as const) {
			const result = await removeAtprotoRecord({
				ownerId: 7,
				collection: "org.anthers.comment",
				uri: URI,
				openWriter: async () => ({ writer: null, reason }),
			});
			expect(result.status).toBe("failed");
		}
	});

	it("still skips cleanly for a revoked or ungranted permission, which retrying cannot fix", async () => {
		for (const reason of ["not_granted", "grant_lost", "off_network"] as const) {
			const result = await removeAtprotoRecord({
				ownerId: 7,
				collection: "org.anthers.comment",
				uri: URI,
				openWriter: async () => ({ writer: null, reason }),
			});
			expect(result).toEqual({ status: "skipped", reason });
		}
	});

	it("treats a refused credential on delete as skipped and a timeout on delete as failed", async () => {
		const refused = await removeAtprotoRecord({
			ownerId: 7,
			collection: "org.anthers.comment",
			uri: URI,
			openWriter: async () => ({
				writer: writerThat(new RepoAuthError("deleteRecord: Forbidden", "did:plc:example123")),
			}),
		});
		expect(refused).toEqual({ status: "skipped", reason: "grant_lost" });

		const w = writerThat(new Error("The operation timed out."));
		const timedOut = await removeAtprotoRecord({
			ownerId: 7,
			collection: "org.anthers.comment",
			uri: URI,
			openWriter: async () => ({ writer: w }),
		});
		expect(timedOut.status).toBe("failed");
		expect(w.deleted).toBe(1);
	});
});

describe("pg-boss retry budgets on the AT Protocol sync queues", () => {
	it("forwards backoff settings to pg-boss rather than dropping them", () => {
		const mapped = toBossSendOptions({
			retryLimit: 10,
			retryDelay: 30,
			retryBackoff: true,
			retryDelayMax: 300,
		});
		expect(mapped).toMatchObject({
			retryLimit: 10,
			retryDelay: 30,
			retryBackoff: true,
			retryDelayMax: 300,
		});
	});

	it("backs off with a ceiling on all three record sync and removal queues", () => {
		for (const queue of [
			QUEUES.SYNC_WORK_LISTING,
			QUEUES.SYNC_ATPROTO_RECORD,
			QUEUES.REMOVE_ATPROTO_RECORD,
		]) {
			const options = JOB_OPTIONS[queue];
			expect(options?.retryBackoff).toBe(true);
			expect(options?.retryDelayMax).toBeGreaterThanOrEqual(300);
			expect(options?.retryLimit ?? 0).toBeGreaterThanOrEqual(10);
		}
		// Removal has no row left for the sweep to find, so it carries the longest window.
		expect(JOB_OPTIONS[QUEUES.REMOVE_ATPROTO_RECORD]?.retryDelayMax).toBeGreaterThan(
			JOB_OPTIONS[QUEUES.SYNC_WORK_LISTING]?.retryDelayMax ?? 0,
		);
	});

	it("runs the reconciling sweep every 15 minutes rather than nightly", () => {
		const schedule = CRON_SCHEDULES.find(([queue]) => queue === QUEUES.RECONCILE_LISTINGS)?.[1];
		expect(schedule).toBe("4,19,34,49 * * * *");
	});
});
