// SPDX-License-Identifier: Apache-2.0
/**
 * The read contract every admin screen consumes: what it may claim while the first read is
 * in flight, after a failure, after a real answer (empty or not), and after a refresh fails
 * over an older answer — plus the ordering rule that makes a late response harmless.
 *
 * 🚨 **Both directions of the failure are silent.** A failed first read that renders as an
 * empty queue looks exactly like a quiet one, and an older answer landing after a newer one
 * looks exactly current. Only a test that controls when each answer arrives can tell them
 * apart, which is why the transport here defers every read.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { useAdminData } from "./load";
import { button, click, mockAdminReads, renderPage, settle } from "./test-reads";

interface Page {
	tag: string;
}

let transport: ReturnType<typeof mockAdminReads>;

beforeEach(() => {
	transport = mockAdminReads();
});

afterEach(() => {
	transport.restore();
});

/** Records the state of the hook on every render, as `path|kind|tag`. */
function Probe({ path, seen }: { path: string; seen: string[] }) {
	const { state, reload } = useAdminData<Page>(path);
	seen.push(
		state.kind === "ready" || state.kind === "stale"
			? `${path}|${state.kind}|${state.data.tag}`
			: `${path}|${state.kind}`,
	);
	return (
		<button type="button" onClick={reload}>
			Reload
		</button>
	);
}

describe("useAdminData", () => {
	test("a first load is loading until an answer arrives", async () => {
		const seen: string[] = [];
		const mounted = renderPage(<Probe path="/api/admin/a" seen={seen} />);
		try {
			await settle();
			expect(seen.at(-1)).toBe("/api/admin/a|loading");
			transport.reads[0].respond({ status: 200, body: { tag: "a" } });
			await settle();
			expect(seen.at(-1)).toBe("/api/admin/a|ready|a");
		} finally {
			mounted.unmount();
		}
	});

	test("a failed first read is failed, never an empty answer", async () => {
		const seen: string[] = [];
		const mounted = renderPage(<Probe path="/api/admin/a" seen={seen} />);
		try {
			transport.reads[0].respond({ status: 500, body: { error: "The database did not answer." } });
			await settle();
			expect(seen.at(-1)).toBe("/api/admin/a|failed");
			expect(seen).not.toContain("/api/admin/a|ready|");
		} finally {
			mounted.unmount();
		}
	});

	test("a refresh failure keeps the last answer and stays stale until a retry succeeds", async () => {
		const seen: string[] = [];
		const mounted = renderPage(<Probe path="/api/admin/a" seen={seen} />);
		try {
			transport.reads[0].respond({ status: 200, body: { tag: "first" } });
			await settle();

			click("Reload");
			transport.reads[1].respond({ status: 503, body: { error: "The API is restarting." } });
			await settle();
			expect(seen.at(-1)).toBe("/api/admin/a|stale|first");

			// The retry begins: the failure is still the truth about the answer on screen
			// until something better replaces it.
			click("Reload");
			expect(button("Reload")).toBeDefined();
			await settle();
			expect(seen.at(-1)).toBe("/api/admin/a|stale|first");

			transport.reads[2].respond({ status: 200, body: { tag: "second" } });
			await settle();
			expect(seen.at(-1)).toBe("/api/admin/a|ready|second");
		} finally {
			mounted.unmount();
		}
	});

	test("a late answer never speaks for a question the screen has moved past", async () => {
		const seen: string[] = [];
		const mounted = renderPage(<Probe path="/api/admin/a" seen={seen} />);
		try {
			// The screen changes its question while the first read is still in flight.
			mounted.rerenderPage(<Probe path="/api/admin/b" seen={seen} />);
			expect(transport.reads.map((read) => read.path)).toEqual(["/api/admin/a", "/api/admin/b"]);

			// The newer question answers first; the older answer lands afterwards, and must
			// not appear under either path.
			transport.reads[1].respond({ status: 200, body: { tag: "b" } });
			await settle();
			transport.reads[0].respond({ status: 200, body: { tag: "a" } });
			await settle();

			expect(seen.at(-1)).toBe("/api/admin/b|ready|b");
			expect(seen).not.toContain("/api/admin/b|ready|a");
			expect(seen).not.toContain("/api/admin/a|ready|a");
		} finally {
			mounted.unmount();
		}
	});
});
