// SPDX-License-Identifier: Apache-2.0
/**
 * The admin app's server: production's `admin.anthers.org` component and the browser tests'
 * preview target are the same Bun server over `dist/`.
 *
 * 🚨 **It sets the frame-deny headers on every admin HTML response.** Production used to be an
 * App Platform static site, which cannot set response headers; a same-site page could frame the
 * console and drive it with the operator's own `SameSite=Strict` cookie. `src/lib/admin-page.ts`
 * carries the reasoning; `/_health` is this service's own health check.
 */
import { resolve } from "node:path";
import { createAdminPageHandler } from "./src/lib/admin-page.js";

const PORT = Number.parseInt(process.env.PORT || "3001", 10);
const API_PORT = /^\d{2,5}$/.test(process.env.API_PORT ?? "") ? process.env.API_PORT : undefined;
const DIST = resolve(import.meta.dir, "dist");

if (import.meta.main) {
	Bun.serve({
		port: PORT,
		fetch: createAdminPageHandler({ dist: DIST, apiPort: API_PORT }),
	});
	console.log(`Serving the admin app from ${DIST} on port ${PORT}`);
}
