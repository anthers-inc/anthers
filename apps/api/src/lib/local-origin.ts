// SPDX-License-Identifier: Apache-2.0
/**
 * The origin where this process serves the local (non-S3) API.
 *
 * Under portless dev the API listens on an ephemeral loopback port behind the proxy, and
 * `PORTLESS_URL` names the https origin the browser reaches it by (`https://api.anthers.localhost`
 * or `https://<branch>.api.anthers.localhost`). A URL minted from the loopback port is
 * cross-origin and mixed-content from the https site host. Browser test sessions and the
 * direct `PORTLESS=0` escape have no `PORTLESS_URL` and keep the `API_PORT`/`PORT` origin
 * the session serves both its pages and `/content/*` from.
 */
export function localOrigin(env: NodeJS.ProcessEnv = process.env): string {
	const portless = (env.PORTLESS_URL ?? "").trim().replace(/\/+$/, "");
	if (portless) return portless;
	const port = env.API_PORT ?? env.PORT ?? "8000";
	return `http://localhost:${port}`;
}
