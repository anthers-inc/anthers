// SPDX-License-Identifier: Apache-2.0
/**
 * Measure the landing page over HTTP/2 in one command.
 *
 * Local `apps/web/serve.ts` is HTTP/1.1, where the browser's six-connection cap changes
 * what a multi-chunk page costs; production is HTTP/2. This script builds the same
 * production bundle into a scratch directory, serves it over TLS with Node's HTTP/2
 * server, loads `/` in Playwright's Chromium, and reports the decoded response bytes of
 * every request the page makes — the measure `80.03 How the Bundle Got Small` and the
 * sweep baseline use. It asserts no timing; run it before and after a bundle change.
 *
 * Usage: `bun run measure:web` (or `make measure-web`). Requires `openssl` to mint a
 * one-shot localhost certificate and Playwright's Chromium (installed by `bun run
 * e2e-install`/`make dev` already).
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createSecureServer } from "node:http2";
import { tmpdir } from "node:os";
import { extname, join, normalize, sep } from "node:path";
import { chromium } from "@playwright/test";

const REPO = join(import.meta.dir, "..");
const WEB = join(REPO, "apps", "web");

const MIME: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".webmanifest": "application/manifest+json; charset=utf-8",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".svg": "image/svg+xml",
	".ico": "image/x-icon",
	".woff": "font/woff",
	".woff2": "font/woff2",
	".m3u8": "application/vnd.apple.mpegurl",
	".txt": "text/plain; charset=utf-8",
	".xml": "application/xml; charset=utf-8",
};

interface MeasuredResource {
	path: string;
	type: string;
	status: number;
	bytes: number;
}

function categoryOf(path: string, contentType: string): string {
	const ext = extname(path.split("?")[0] ?? "").toLowerCase();
	if (ext === ".js") return "javascript";
	if (ext === ".css") return "css";
	if (ext === ".woff" || ext === ".woff2") return "fonts";
	if (
		contentType.startsWith("image/") ||
		[".png", ".jpg", ".jpeg", ".webp", ".svg", ".ico"].includes(ext)
	) {
		return "images";
	}
	if (path === "/" || ext === ".html") return "document";
	return "other";
}

function build(distDir: string): void {
	const proc = Bun.spawnSync(["bun", "run", "build.ts"], {
		cwd: WEB,
		env: { ...process.env, WEB_BUILD_OUTDIR: distDir },
		stdout: "pipe",
		stderr: "pipe",
	});
	if (proc.exitCode !== 0) {
		console.error(new TextDecoder().decode(proc.stderr));
		throw new Error("web build failed");
	}
}

function mintCertificate(dir: string): { key: Buffer; cert: Buffer } {
	const key = join(dir, "localhost-key.pem");
	const cert = join(dir, "localhost-cert.pem");
	execFileSync(
		"openssl",
		[
			"req",
			"-x509",
			"-newkey",
			"rsa:2048",
			"-nodes",
			"-keyout",
			key,
			"-out",
			cert,
			"-days",
			"1",
			"-subj",
			"/CN=127.0.0.1",
			"-addext",
			"subjectAltName=IP:127.0.0.1",
		],
		{ stdio: "ignore" },
	);
	return { key: readFileSync(key), cert: readFileSync(cert) };
}

function serveDist(
	distDir: string,
	tls: { key: Buffer; cert: Buffer },
): Promise<{
	close: () => Promise<void>;
	port: number;
}> {
	return new Promise((resolve, reject) => {
		const server = createSecureServer({ ...tls, allowHTTP1: false });
		server.on("request", (req, res) => {
			const pathname = decodeURIComponent(new URL(req.url ?? "/", "https://127.0.0.1").pathname);
			if (pathname.startsWith("/api/")) {
				res.writeHead(404, { "content-type": "application/json" });
				res.end(JSON.stringify({ error: "Not found" }));
				return;
			}
			const relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
			const file = normalize(join(distDir, relative));
			if (file !== distDir && !file.startsWith(`${distDir}${sep}`)) {
				res.writeHead(403, { "content-type": "text/plain" });
				res.end("Forbidden");
				return;
			}
			if (!existsSync(file) || statSync(file).isDirectory()) {
				res.writeHead(404, { "content-type": "text/plain" });
				res.end("Not found");
				return;
			}
			const body = readFileSync(file);
			res.writeHead(200, {
				"content-type": MIME[extname(file).toLowerCase()] ?? "application/octet-stream",
				"content-length": body.byteLength,
				"cache-control": "no-store",
			});
			res.end(body);
		});
		server.on("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			if (!address || typeof address === "string") {
				reject(new Error("HTTP/2 server did not bind a TCP port"));
				return;
			}
			resolve({
				port: address.port,
				close: () =>
					new Promise((done) => {
						server.close(() => done());
					}),
			});
		});
	});
}

function formatBytes(bytes: number): string {
	return bytes.toLocaleString("en-US");
}

async function measure(distDir: string): Promise<void> {
	const scratch = mkdtempSync(join(tmpdir(), "anthers-web-measure-"));
	const tls = mintCertificate(scratch);
	const server = await serveDist(distDir, tls);
	const browser = await chromium.launch({ args: ["--no-sandbox"] });
	try {
		const context = await browser.newContext({
			ignoreHTTPSErrors: true,
			viewport: { width: 1280, height: 720 },
		});
		const page = await context.newPage();
		const resources = new Map<string, MeasuredResource>();
		page.on("response", async (response) => {
			try {
				const body = await response.body();
				const url = new URL(response.url());
				resources.set(url.pathname, {
					path: url.pathname,
					type: response.headers()["content-type"] ?? "",
					status: response.status(),
					bytes: body.byteLength,
				});
			} catch {
				/* A redirected/aborted response is not part of the decoded-byte total. */
			}
		});

		const started = performance.now();
		await page.goto(`https://127.0.0.1:${server.port}/`, {
			waitUntil: "networkidle",
			timeout: 30_000,
		});
		await page.evaluate(() => document.fonts.ready);
		await page.waitForTimeout(150);
		const elapsedMs = Math.round(performance.now() - started);
		const navigation = await page.evaluate(() => {
			const entry = performance.getEntriesByType("navigation")[0] as
				| PerformanceNavigationTiming
				| undefined;
			const resources = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
			return {
				protocol: entry?.nextHopProtocol ?? "",
				loadEventEnd: entry ? Math.round(entry.loadEventEnd) : null,
				rendered: Boolean(document.querySelector("#root")?.childElementCount),
				resourceBytes: Object.fromEntries(
					resources.map((resource) => [new URL(resource.name).pathname, resource.decodedBodySize]),
				),
			};
		});

		for (const [path, decoded] of Object.entries(navigation.resourceBytes)) {
			const held = resources.get(path);
			if (held) {
				if (held.bytes === 0 && decoded > 0) held.bytes = decoded;
			} else if (decoded > 0) {
				resources.set(path, { path, type: "", status: 200, bytes: decoded });
			}
		}

		const measured = [...resources.values()]
			.filter((resource) => resource.status >= 200 && resource.status < 400)
			.sort((a, b) => b.bytes - a.bytes);
		const categories = new Map<string, { bytes: number; count: number }>();
		for (const resource of measured) {
			const category = categoryOf(resource.path, resource.type);
			const row = categories.get(category) ?? { bytes: 0, count: 0 };
			row.bytes += resource.bytes;
			row.count += 1;
			categories.set(category, row);
		}
		const total = measured.reduce((sum, resource) => sum + resource.bytes, 0);
		console.log(
			`HTTP/2 (${navigation.protocol || "unknown"}) landing page: ${measured.length} responses, ${formatBytes(total)} bytes decoded, load ${elapsedMs} ms (loadEventEnd ${navigation.loadEventEnd ?? "n/a"} ms), rendered ${navigation.rendered ? "yes" : "NO"}`,
		);
		for (const category of ["document", "javascript", "css", "fonts", "images", "other"]) {
			const row = categories.get(category);
			if (!row) continue;
			console.log(
				`  ${category.padEnd(10)} ${formatBytes(row.bytes).padStart(10)} bytes  (${row.count})`,
			);
		}
		console.log("Resources, largest first:");
		for (const resource of measured) {
			console.log(
				`  ${formatBytes(resource.bytes).padStart(10)}  ${resource.path}${resource.type ? `  [${resource.type.split(";")[0]}]` : ""}`,
			);
		}
	} finally {
		await browser.close();
		await server.close();
		rmSync(scratch, { recursive: true, force: true });
	}
}

async function main(): Promise<void> {
	const scratch = mkdtempSync(join(tmpdir(), "anthers-web-measure-build-"));
	const distDir = join(scratch, "dist");
	try {
		build(distDir);
		await measure(distDir);
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}

if (import.meta.main) {
	await main();
}

export { categoryOf, formatBytes };
