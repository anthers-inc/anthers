// SPDX-License-Identifier: Apache-2.0
/**
 * Three security branches read `NODE_ENV`, which production does not set — so each of them
 * silently took its development branch on the live site.
 *
 * 🚨 **Every case below is written against PRODUCTION'S ACTUAL ENVIRONMENT, which is
 * `FRONTEND_URL=https://anthers.org` with `NODE_ENV` deleted.** That distinction is the whole
 * point of this file. A test that sets `NODE_ENV="production"` and then asserts the strict
 * behavior describes the author's model of production rather than production, and two
 * ATProto defects shipped green past exactly that mistake (see the note in the wiki's *Writing Tests That Can Fail*). Each
 * `describe` therefore deletes `NODE_ENV` explicitly rather than relying on it being unset.
 *
 * ⚠️ **These are unit assertions and they are not the verification.** A `Set-Cookie` header
 * built in-process proves the code's intent; only `curl -I` against the live site proves the
 * deployment's. Both were run — see the task record.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { type Context, Hono } from "hono";
import { PENDING_SIGNUP_COOKIE, setSecureCookie, setSessionCookie } from "../lib/cookies.js";
import { isPublicDeployment, publicOrigin } from "../lib/deployment.js";
import { allowedOrigins, publicStatusOrigins } from "../origins.js";
import { sendAbuseAlert } from "../services/email.js";

const TOUCHED = [
	"BASE_URL",
	"FRONTEND_URL",
	"NODE_ENV",
	"PREVIEW_PORT",
	"STATUS_PAGE_URL",
] as const;
const saved = new Map<string, string | undefined>();

beforeEach(() => {
	for (const key of TOUCHED) saved.set(key, process.env[key]);
});

afterEach(() => {
	for (const key of TOUCHED) {
		const value = saved.get(key);
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
});

/** Production, as the live App Platform spec actually configures it. */
function asProduction(): void {
	delete process.env.BASE_URL;
	delete process.env.NODE_ENV;
	process.env.FRONTEND_URL = "https://anthers.org";
}

/** A developer's machine, as `.env.example` and the code's own fallbacks describe it. */
function asDevelopment(): void {
	delete process.env.BASE_URL;
	delete process.env.NODE_ENV;
	process.env.FRONTEND_URL = "http://localhost:3000";
}

describe("publicOrigin", () => {
	it("reads an https origin as public with NODE_ENV unset", () => {
		expect(publicOrigin({ FRONTEND_URL: "https://anthers.org" })).toBe("https://anthers.org");
		expect(isPublicDeployment({ FRONTEND_URL: "https://anthers.org" })).toBe(true);
	});

	it("does not mistake the dev origin for a public one", () => {
		// Dev sets FRONTEND_URL too. A check for whether the variable is SET rather than what
		// scheme it carries would call every developer's machine production.
		expect(publicOrigin({ FRONTEND_URL: "http://localhost:3000" })).toBeNull();
		expect(isPublicDeployment({})).toBe(false);
	});

	it("ignores NODE_ENV in both directions, which is the point of the helper", () => {
		// 🚨 The label is not the thing. `NODE_ENV=production` with no public origin is a
		// misconfiguration, not a deployment; an https origin with no NODE_ENV is production.
		expect(isPublicDeployment({ NODE_ENV: "production" })).toBe(false);
		expect(
			isPublicDeployment({ NODE_ENV: "development", FRONTEND_URL: "https://anthers.org" }),
		).toBe(true);
	});

	it("prefers BASE_URL, strips trailing slashes, and accepts any scheme casing", () => {
		expect(
			publicOrigin({ BASE_URL: "https://api.anthers.org/", FRONTEND_URL: "https://anthers.org" }),
		).toBe("https://api.anthers.org");
		expect(publicOrigin({ FRONTEND_URL: "HTTPS://anthers.org///" })).toBe("HTTPS://anthers.org");
	});

	it("treats an empty value as absent", () => {
		// `Number("")` is 0 and `""` is not undefined: this repo has been bitten by both.
		expect(publicOrigin({ BASE_URL: "", FRONTEND_URL: "https://anthers.org" })).toBe(
			"https://anthers.org",
		);
		expect(isPublicDeployment({ FRONTEND_URL: "  " })).toBe(false);
	});
});

describe("allowedOrigins in production's actual environment", () => {
	it("admits no localhost origin", () => {
		// 🚨 The live defect: any page served from localhost on a visitor's machine could make
		// CREDENTIALED cross-origin requests to anthers.org, read the responses, and pass the
		// CSRF origin check, because allowedOrigins() is shared by both.
		asProduction();
		const origins = allowedOrigins();
		// Matched by SHAPE rather than by listing the four ports, so a fifth dev origin added
		// to the other branch cannot slip past this assertion.
		expect(origins.filter((o) => /^https?:\/\/localhost(:|$)/.test(o))).toEqual([]);
		expect(origins).toContain("https://anthers.org");
		// The desktop Studio's own origins survive: they are bearer-authenticated, so they
		// carry no ambient authority, and both merely LOOK like localhost.
		expect(origins).toContain("tauri://localhost");
		expect(origins).toContain("http://tauri.localhost");
		// The standalone status page's origin is a public, credential-less read. It is NOT
		// in the credentialed CORS and CSRF list; the status route serves it its own CORS.
		expect(origins).not.toContain("https://status.anthers.org");
		expect(publicStatusOrigins()).toContain("https://status.anthers.org");
	});

	it("admits a configured status-page origin over the default, and none on a dev checkout without one", () => {
		asProduction();
		process.env.STATUS_PAGE_URL = "https://status.staging.example.org/";
		// The trailing slash is normalized away — an allowlist entry that never matches a
		// browser's actual Origin header would be a guard that never fires.
		expect(publicStatusOrigins()).toContain("https://status.staging.example.org");
		expect(publicStatusOrigins()).not.toContain("https://status.anthers.org");
		asDevelopment();
		delete process.env.STATUS_PAGE_URL;
		// A dev checkout serves no status page, so it admits no origin for one.
		expect(publicStatusOrigins()).toEqual([]);
	});

	it("still admits the dev and e2e origins on a developer's machine", () => {
		asDevelopment();
		const origins = allowedOrigins();
		expect(origins).toContain("http://localhost:3000");
		expect(origins).toContain("http://localhost:4173");
	});

	it("admits a browser test session's preview port on a developer's machine, and only that port", () => {
		asDevelopment();
		process.env.PREVIEW_PORT = "41234";
		const origins = allowedOrigins();
		expect(origins).toContain("http://localhost:41234");
		expect(origins).not.toContain("http://localhost:41235");
	});

	it("ignores a preview port in production, where no session runs", () => {
		asProduction();
		process.env.PREVIEW_PORT = "41234";
		expect(allowedOrigins().filter((o) => o.includes("41234"))).toEqual([]);
	});
});

/** Read the cookie a browser would actually be sent, rather than the options object. */
async function setCookieHeader(write: (c: Context) => void, cookie = ""): Promise<string> {
	const headers = await setCookieHeaders(write, cookie);
	return headers.join(", ");
}

async function setCookieHeaders(write: (c: Context) => void, cookie = ""): Promise<string[]> {
	const app = new Hono();
	app.get("/", (c) => {
		write(c);
		return c.body(null, 204);
	});
	const res = await app.request("http://localhost/", {
		headers: cookie ? { cookie } : undefined,
	});
	const headers = res.headers as Headers & { getSetCookie?: () => string[] };
	return headers.getSetCookie?.() ?? [headers.get("set-cookie") ?? ""];
}

describe("cookies in production's actual environment", () => {
	it("marks the session cookie Secure", async () => {
		asProduction();
		const header = await setCookieHeader((c) => setSessionCookie(c, "tok"));
		expect(header).toContain("session=tok");
		expect(header).toContain("Secure");
		expect(header).toContain("HttpOnly");
	});

	it("marks the pending-signup cookie Secure, through the same helper", async () => {
		// The pending cookie carried its own copy of these attributes and its own NODE_ENV
		// branch. It goes through `setSecureCookie` now, so this asserts the shared policy the
		// route actually calls rather than a second description of it. ⚠️ Named through the
		// constant rather than as a literal: the cookie was renamed on 2026-08-26 when the
		// parked ATProto identity generalized into a pending account both doors write, and a
		// literal here would have kept asserting the attributes of a cookie nothing sets.
		asProduction();
		const header = await setCookieHeader((c) =>
			setSecureCookie(c, PENDING_SIGNUP_COOKIE, "tok", 600),
		);
		expect(header).toContain(`${PENDING_SIGNUP_COOKIE}=tok`);
		expect(header).toContain("Secure");
	});

	it("is host-only, so a sibling host like status.anthers.org never receives the session cookie", async () => {
		asProduction();
		const header = await setCookieHeader((c) => setSessionCookie(c, "tok"));
		expect(header).toContain("session=tok");
		expect(header.toLowerCase()).not.toContain("domain=");
		expect(header).not.toContain(".anthers.org");
	});

	it("clears the legacy parent-domain cookie when a browser still presents one", async () => {
		asProduction();
		const headers = await setCookieHeaders(
			(c) => setSessionCookie(c, "new-token"),
			"session=old-token",
		);
		const set = headers.find((h) => h.startsWith("session=new-token"));
		expect(set).toBeDefined();
		expect(set!.toLowerCase()).not.toContain("domain=");
		const clear = headers.find((h) => h.includes("Domain=.anthers.org"));
		expect(clear).toBeDefined();
		expect(clear).toContain("session=;");
		expect(clear).toContain("Max-Age=0");
	});

	it("leaves Secure off in development, where the site is plain http", async () => {
		asDevelopment();
		const header = await setCookieHeader((c) => setSessionCookie(c, "tok"));
		expect(header).toContain("session=tok");
		expect(header).not.toContain("Secure");
	});
});

/**
 * The abuse mailbox is the one channel that must never be trained to be skimmed.
 *
 * 🚨 **This is the guard that did not exist on 2026-08-26**, when a worker running on a
 * developer's machine with a real `RESEND_API_KEY` drained a whole session's test fixtures
 * into a real inbox — 390 floor alerts, 168 of them in one hour. `sendEmail` already refused
 * under the test runner, and that was not enough: the tests were not sending, they were
 * writing `moderation_reports` rows that `escalate-reports` picked up five minutes later, in
 * a different process where the test-runner guard does not apply.
 *
 * ⚠️ Asserted through `sendAbuseAlert` rather than through the escalators that call it,
 * because it is the sender that has to hold this. An escalator asserted alone would keep
 * passing if a third caller mailed `abuse@` directly.
 */
describe("the abuse mailbox is not reachable from a developer's machine", () => {
	/**
	 * What the sender said it did.
	 *
	 * 🚨 **The return value cannot tell the two branches apart, and a first draft of these
	 * tests did not notice.** Both answer `{sent: false}` — one because the gate refused, the
	 * other because `sendEmail` refuses under the test runner — so an assertion on the result
	 * alone passes with the gate deleted. The warning is the only observable that says *which*
	 * refusal happened, which makes it the thing worth asserting.
	 */
	async function warningFrom(run: () => Promise<unknown>): Promise<string> {
		const original = console.warn;
		const lines: string[] = [];
		console.warn = (...args: unknown[]) => {
			lines.push(args.join(" "));
		};
		try {
			await run();
		} finally {
			console.warn = original;
		}
		return lines.join("\n");
	}

	it("withholds the alert off a public deployment, and says so", async () => {
		asDevelopment();
		delete process.env.ABUSE_ALERTS_ENABLED;
		let result: unknown;
		const warned = await warningFrom(async () => {
			result = await sendAbuseAlert({ subject: "Floor report", html: "<p>x</p>" });
		});

		expect(warned).toMatch(/withheld abuse alert/i);
		// `sent: false` rather than a throw: the caller has already committed the report, and
		// it must leave `escalated_at` null — a row claiming somebody was told, when nobody
		// was, is worse than one that admits it.
		expect(result).toEqual({ sent: false, messageId: null });
	});

	it("sends anyway when somebody asks for it explicitly", async () => {
		// The delivery loop is worth exercising against a real mailbox on purpose. What must
		// not happen is exercising it by accident. ⚠️ It gets as far as `sendEmail`, which
		// refuses under the test runner — so what this pins is that the gate OPENED, named by
		// which refusal came back.
		asDevelopment();
		process.env.ABUSE_ALERTS_ENABLED = "true";
		try {
			const warned = await warningFrom(() =>
				sendAbuseAlert({ subject: "Floor report", html: "<p>x</p>" }),
			);
			expect(warned).not.toMatch(/withheld abuse alert/i);
			expect(warned, "it reached the sender, which is as far as a test may go").toMatch(
				/test run — not sending|RESEND_API_KEY unset/i,
			);
		} finally {
			delete process.env.ABUSE_ALERTS_ENABLED;
		}
	});
});
