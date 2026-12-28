// SPDX-License-Identifier: Apache-2.0
import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ADMIN_FRAME_HEADERS, createAdminPageHandler } from "./admin-page";

async function fixture(): Promise<{ dist: string; cleanup: () => Promise<void> }> {
	const dist = await mkdtemp(join(tmpdir(), "anthers-admin-page-"));
	await mkdir(join(dist, "assets"));
	await writeFile(join(dist, "index.html"), "<!doctype html><head></head><body>admin</body>");
	await writeFile(join(dist, "assets", "app.js"), "console.log('admin');");
	return { dist, cleanup: () => rm(dist, { recursive: true, force: true }) };
}

describe("the admin page handler", () => {
	test("frame-denies the admin HTML on the root, index and SPA fallback", async () => {
		const { dist, cleanup } = await fixture();
		try {
			const fetch = createAdminPageHandler({ dist });
			for (const path of ["/", "/index.html", "/accounts/42"]) {
				const res = await fetch(new Request(`http://admin.test${path}`));
				expect(res.status, path).toBe(200);
				expect(res.headers.get("X-Frame-Options"), path).toBe("DENY");
				expect(res.headers.get("Content-Security-Policy"), path).toBe(
					ADMIN_FRAME_HEADERS["Content-Security-Policy"],
				);
				expect(await res.text(), path).toContain("admin");
			}
		} finally {
			await cleanup();
		}
	});

	test("serves a built asset and the health probe", async () => {
		const { dist, cleanup } = await fixture();
		try {
			const fetch = createAdminPageHandler({ dist });
			const asset = await fetch(new Request("http://admin.test/assets/app.js"));
			expect(asset.status).toBe(200);
			expect(await asset.text()).toContain("console.log");
			const health = await fetch(new Request("http://admin.test/_health"));
			expect(health.status).toBe(200);
			expect(await health.text()).toBe("ok");
		} finally {
			await cleanup();
		}
	});

	test("announces a browser session's dev API port in the HTML head", async () => {
		const { dist, cleanup } = await fixture();
		try {
			const fetch = createAdminPageHandler({ dist, apiPort: "45678" });
			const res = await fetch(new Request("http://admin.test/"));
			expect(await res.text()).toContain('<meta name="anthers-dev-api-port" content="45678">');
			expect(res.headers.get("X-Frame-Options")).toBe("DENY");
		} finally {
			await cleanup();
		}
	});
});
