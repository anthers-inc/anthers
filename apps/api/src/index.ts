// SPDX-License-Identifier: Apache-2.0
// Side-effect import, and it must stay FIRST: it fills non-secret config from the
// committed .do/app.yaml before any route module reads process.env. No-ops in
// production, where that file is not in the image. See dev-spec-env.ts.
import "./dev-spec-env.js";
import { isDevCheckout } from "@anthers/db/dev-only";
import { Hono } from "hono";
import { serveStatic } from "hono/bun";
import { cors } from "hono/cors";
import { secureHeaders } from "hono/secure-headers";
import { csrfProtection } from "./middleware/csrf.js";
import { requestLog } from "./middleware/request-log.js";
import { adminOrigins, allowedOrigins } from "./origins.js";
import { accountRoutes } from "./routes/accounts.js";
import { adminRoutes } from "./routes/admin.js";
import { atprotoRoutes } from "./routes/atproto.js";
import { authRoutes } from "./routes/auth.js";
import { createBuildDeliveryRoutes, isBuildDeliveryRequest } from "./routes/build-delivery.js";
import { contentRoutes } from "./routes/content.js";
import { deletionConfirmationRoutes } from "./routes/deletion-confirmation.js";
import { createDevBuildRoutes } from "./routes/dev-build.js";
import { discordRoutes } from "./routes/discord.js";
import { dmcaRoutes } from "./routes/dmca.js";
import { errorCaptureRoutes } from "./routes/errors.js";
import { integrationRoutes } from "./routes/integrations.js";
import { managingAppRoutes } from "./routes/managing-app.js";
import { mediaUploadSessionRoutes } from "./routes/media-upload-sessions.js";
import { moderationRoutes } from "./routes/moderation.js";
import { nounRoutes } from "./routes/noun.js";
import { orderRoutes } from "./routes/orders.js";
import { paymentRoutes } from "./routes/payments.js";
import { createPlayPageRoutes } from "./routes/play-page.js";
import { searchRoutes } from "./routes/search.js";
import { statusRoutes } from "./routes/status.js";
import { subscriptionRoutes } from "./routes/subscriptions.js";
import { trafficRoutes } from "./routes/traffic.js";
import { webBuildRoutes } from "./routes/web-builds.js";
import { webhookRoutes } from "./routes/webhooks.js";
import { workManifestRoutes } from "./routes/work-manifest.js";
import { alertDue, alertOperational, captureError, redactRoute } from "./services/error-tracker.js";
import { healthReport } from "./services/health.js";
import { runInRequestScope } from "./services/request-scope.js";
import { isQuarantinedKey } from "./services/storage/acl.js";
import { isLocalStorage } from "./services/storage/index.js";
import { LocalStorageService } from "./services/storage/local.js";

// The site's credentialed CORS and the admin's are separate policies: the admin app is
// same-origin with its API, and the site origin must never be able to read an admin
// response with the operator's cookie. Applying the site list to `/api/admin/*` was the
// defect; this is the one place the two are chosen.
const siteCors = cors({ origin: allowedOrigins(), credentials: true });
const adminCors = cors({ origin: adminOrigins(), credentials: true });

const app = new Hono()
	.use(requestLog)
	// One read cache per request, so repeated viewer, preference, parental and owner reads
	// within a single request share one database lookup instead of paying for each.
	.use((_c, next) => runInRequestScope(() => next()))
	// The dev build-delivery harness frames its build from the preview page, which is a
	// different origin (port) than this API, and `secureHeaders` below stamps
	// `X-Frame-Options: SAMEORIGIN` on every response — which blocks exactly that frame.
	// A build can never be same-origin with the thing embedding it (that's the whole point of
	// anthers.run), so for these routes and only these routes the header comes off. This is
	// registered BEFORE `secureHeaders` so its post-`next()` segment runs after and wins.
	// Dev-only, refuse-closed: the registration of the routes is gated on `isDevCheckout()`.
	.use("/api/dev/build/*", async (c, next) => {
		await next();
		c.res.headers.delete("X-Frame-Options");
	})
	// The same for the production delivery routes: the Work page frames the entry URL,
	// which answers on the Work's delivery host — a different origin from the page by
	// design. Host-scoped by the same guard the routes themselves refuse on, so the
	// header comes off nowhere else.
	.use("/build/*", async (c, next) => {
		await next();
		if (isBuildDeliveryRequest(c.req.url)) c.res.headers.delete("X-Frame-Options");
	})
	.use(secureHeaders({ crossOriginResourcePolicy: "cross-origin" }))
	.use((c, next) => {
		if (c.req.path.startsWith("/api/admin")) return adminCors(c, next);
		// The status page has its own credential-less CORS on its router. The site policy
		// would add `Access-Control-Allow-Credentials: true` to the same response.
		if (c.req.path.startsWith("/api/status")) return next();
		return siteCors(c, next);
	})
	.use(csrfProtection)
	// The hand-rolled error tracker: every unhandled exception in a route lands here —
	// fingerprinted, deduped into `error_events`, and alerted on first sight. Registered
	// before the routes so it sees everything they throw. Its own failure logs and
	// continues; a capture that fails is never the error that pages (services/error-tracker.ts).
	.onError(async (error, c) => {
		const captured = await captureError({
			source: "api",
			message: error instanceof Error ? error.message : String(error),
			stack: error instanceof Error ? error.stack : undefined,
			context: { route: redactRoute(c.req.path), method: c.req.method },
		});
		const due = captured ? (captured.firstSeen ? true : await alertDue(captured)) : false;
		if (captured && due) {
			await alertOperational(captured, error, c.req);
		}
		console.error(`[api] unhandled error on ${c.req.method} ${c.req.path}:`, error);
		return c.json({ error: "Something went wrong" }, 500);
	})
	// Serve uploaded content files from local filesystem in dev mode
	.use("/content/*", async (c, next) => {
		if (!isLocalStorage) return next();
		// 🚨 Quarantined material sits under CONTENT_ROOT like everything else, and this
		// middleware serves that directory unsigned and unauthenticated. In S3 mode the
		// private bucket has no public door, so refusing to sign the key is enough; here
		// the directory IS the door and a guessed path would open it. Refused before
		// serveStatic looks at the filesystem at all.
		if (isQuarantinedKey(decodeURIComponent(c.req.path).slice("/content/".length))) {
			return c.json({ error: "Not found" }, 404);
		}
		return serveStatic({
			root: LocalStorageService.getContentRoot(),
			rewriteRequestPath: (path) => path.slice("/content".length),
		})(c, next);
	})
	.get("/health", async (c) => {
		// The deepened health check: Postgres and the queue rather than only liveness —
		// services/health.ts carries why the shallow answer was a lie by omission. The
		// response still returns fast (both probes are single reads with the server's own
		// timeouts), and answers 200 only for operational-or-degraded, so a container-level
		// health check that maps non-200 to "restart me" restarts a genuinely broken app.
		const report = await healthReport();
		return c.json(report, report.state === "down" ? 503 : 200);
	})
	.route("/api/auth", authRoutes)
	.route("/api/auth/deletion-confirmation", deletionConfirmationRoutes)
	.route("/api/atproto", atprotoRoutes)
	// The managing-app identity and the space gate: `/.well-known/did.json` at the host
	// root (where `did:web` looks) and `/xrpc/…` (where an atproto service answers). Their
	// paths are absolute, so the router mounts at the root rather than under a prefix.
	.route("/", managingAppRoutes)
	.route("/api/accounts", accountRoutes)
	.route("/api/discord", discordRoutes)
	.route("/api/content", contentRoutes)
	// A gated Work's manifest is a read of another server, not a row; it lives beside the
	// Work routes but has its own service, so the access check and the protocol stay together.
	.route("/api/content", workManifestRoutes)
	.route("/api/search", searchRoutes)
	.route("/api/content/media-upload", mediaUploadSessionRoutes)
	.route("/api/noun", nounRoutes)
	.route("/api/payments", paymentRoutes)
	.route("/api/orders", orderRoutes)
	.route("/api/subscriptions", subscriptionRoutes)
	.route("/api/integrations", integrationRoutes)
	.route("/api/moderation", moderationRoutes)
	.route("/api/dmca", dmcaRoutes)
	// The browser-build routes live on their own mount rather than under /api/content:
	// two routers at one mount path merge at runtime but not in the typed RPC client, so
	// `client.api.content.works[":id"].web-build…` does not type. A distinct prefix keeps
	// the client honest; the routes still address /works/:id inside it.
	.route("/api/web-builds", webBuildRoutes)
	// Build delivery — the file half. Mounted unconditionally in DEV; in production the
	// routes answer only on a delivery host (the host guard in the module), and the
	// mount itself goes in only when `BUILD_ORIGIN_SUFFIX` names one. Refuses closed in
	// both directions, the same shape `admin-host.ts` runs.
	.route("/build", createBuildDeliveryRoutes())
	// The play page — the server-rendered parent an isolation build plays inside. Same
	// host as the API (anthers.org), by design: it is the page that holds the session
	// AND carries COOP/COEP, which is the combination the SPA cannot be. Under /api
	// rather than bare /play because production ingress routes only /api (and /health)
	// to this component — a bare path would fall to the web static site and 404.
	.route("/api/play", createPlayPageRoutes())
	.route("/api/admin", adminRoutes)
	.route("/api/webhooks", webhookRoutes)
	.route("/api/status", statusRoutes)
	.route("/api/errors", errorCaptureRoutes)
	.route("/api/traffic", trafficRoutes);

/**
 * The dev-only build-delivery harness, registered only from a checkout. Keeping the mount
 * here — rather than inside `createDevBuildRoutes` — is the first of the three refuse-closed
 * layers: the production image carries no `.do/app.yaml` and no `Makefile`, so the route is
 * never attached there and `/api/dev/build/*` 404s. The module enforces the other two.
 */
const devApp = isDevCheckout() ? app.route("/api/dev", createDevBuildRoutes()) : app;

// This module is the Hono app and nothing else. It is never a process entry point —
// `server.ts` is, and it owns the Bun.serve object (port, fetch, websocket).
//
// Keep it that way. The two roles look like one thing: Bun reads the entry module's
// default export as its server config, while all 28 API suites do
// `import app from "../index"` and call `app.fetch(new Request(...))`. Those are only
// compatible while `fetch` is a one-argument function returning a Response — and the
// P2P work needed a WebSocket upgrade intercepted ahead of Hono, which makes it
// `(req, server)` returning `undefined` after an upgrade. Merging the roles to get that
// took `main` red with 680 typecheck errors across every suite, none of them test bugs.
//
// So a WebSocket handler, an upgrade intercept, or anything else wanting the Bun server
// object goes in `server.ts`. Adding it here breaks the tests, at a distance, in a way
// that reads as their fault.
export default devApp;

export type AppType = typeof devApp;
