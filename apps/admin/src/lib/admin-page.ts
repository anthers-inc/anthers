// SPDX-License-Identifier: Apache-2.0
/**
 * The admin app's page handler: built assets, the SPA fallback, and the frame protection every
 * admin document must carry.
 *
 * 🚨 **The admin console is the operator's surface and it must never render inside a frame.**
 * A same-site page can frame `admin.anthers.org` — `SameSite=Strict` does not stop a same-site
 * frame — and the framed app's own requests carry the admin Origin, so a transparent overlay
 * can press destructive controls. `Content-Security-Policy: frame-ancestors 'none'` and
 * `X-Frame-Options: DENY` are both sent on the HTML, served here for production (`apps/admin/serve.ts`,
 * an App Platform service) and for the browser tests' preview alike. App Platform static sites
 * cannot set response headers, which is why production does not use one for the admin app.
 */
import { resolve, sep } from "node:path";

/** The headers every admin HTML response carries. Both are sent for older and newer clients. */
export const ADMIN_FRAME_HEADERS = {
	"Content-Security-Policy": "frame-ancestors 'none'",
	"X-Frame-Options": "DENY",
} as const;

export interface AdminPageOptions {
	/** The built admin app directory (`apps/admin/dist`). */
	dist: string;
	/** A non-default API port for a browser test session; omitted in production. */
	apiPort?: string;
}

/** Build the fetch handler that serves the admin app from `dist`. */
export function createAdminPageHandler({ dist, apiPort }: AdminPageOptions) {
	const root = resolve(dist);

	async function indexHtml(): Promise<Response> {
		const file = Bun.file(resolve(root, "index.html"));
		let body: BodyInit = file;
		if (apiPort) {
			const html = (await file.text()).replace(
				"<head>",
				`<head><meta name="anthers-dev-api-port" content="${apiPort}">`,
			);
			body = html;
		}
		return new Response(body, {
			headers: {
				"Content-Type": "text/html;charset=utf-8",
				...ADMIN_FRAME_HEADERS,
			},
		});
	}

	return async function fetch(req: Request): Promise<Response> {
		const url = new URL(req.url);
		if (url.pathname === "/_health") return new Response("ok");
		if (url.pathname === "/index.html") return indexHtml();

		let decoded: string;
		try {
			decoded = decodeURIComponent(url.pathname);
		} catch {
			return indexHtml();
		}
		const filePath = resolve(root, `.${decoded}`);
		if (filePath === root || filePath.startsWith(root + sep)) {
			const file = Bun.file(filePath);
			if (await file.exists()) return new Response(file);
		}
		return indexHtml();
	};
}
