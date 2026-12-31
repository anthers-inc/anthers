// SPDX-License-Identifier: Apache-2.0
/**
 * The store that carries a hosted build from the Upload page to its registered file list.
 *
 * Tested without a browser because the failure it guards against is silent: a build whose
 * files all went up but whose registration never ran is an open row with bytes behind it
 * and nothing a player can load. The order — create, one PUT per file, register, complete
 * — is the property, and each phase's failure leaves the creator a sentence rather than a
 * half-finished build they have to guess about.
 */
import { afterEach, describe, expect, it } from "bun:test";
import type { NativeRuntime, NativeTransportRequest, NativeTransportResponse } from "./rpc";
import { pickBuildFolder, type WebBuildPick } from "./web-build-files";
import {
	type BuildFileRef,
	createWebBuildUploadStore,
	directBuildUpload,
	putToStorage,
	type WebBuildUploadInput,
	type WebBuildUploadTransport,
} from "./web-build-uploads";

function file(path: string, bytes = "bytes"): File {
	const f = new File([bytes], path.split("/").pop() ?? path);
	Object.defineProperty(f, "webkitRelativePath", { value: path });
	return f;
}

function pick(): WebBuildPick {
	return pickBuildFolder([
		file("web/index.html", "<html></html>"),
		file("web/index.js", "boot()"),
		file("web/index.pck", "pack"),
	]);
}

const INPUT: WebBuildUploadInput = { entryPath: "web/index.html", requiresIsolation: true };

/** A transport that answers at once and records the ceremony it was asked for. */
function recordingTransport(overrides: Partial<WebBuildUploadTransport> = {}) {
	const calls: string[] = [];
	const transport: WebBuildUploadTransport = {
		async create(workId, input) {
			calls.push(`create ${workId} ${input.entryPath} ${input.requiresIsolation}`);
			return 42;
		},
		async put(_workId, buildId, { path }, onProgress) {
			calls.push(`put ${buildId} ${path}`);
			onProgress(50);
			return {
				path,
				storageRef: `creators/1/web-builds/${buildId}/${path}`,
				fileSize: 6,
				contentType: "",
			};
		},
		async register(_workId, buildId, files: BuildFileRef[]) {
			calls.push(`register ${buildId} ${files.length}`);
		},
		async complete(_workId, buildId, input) {
			calls.push(`complete ${buildId} ${input.entryPath}`);
		},
		...overrides,
	};
	return { transport, calls };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("web build uploads", () => {
	it("creates the build, puts every file, registers the list, then completes it", async () => {
		const t = recordingTransport();
		const store = createWebBuildUploadStore(t.transport);
		const id = store.start(7, pick(), INPUT);
		expect(store.list()[0]).toMatchObject({
			workId: 7,
			entryPath: "web/index.html",
			requiresIsolation: true,
			status: "uploading",
		});
		expect(store.active()).toBe(true);

		await tick();
		await tick();
		expect(t.calls).toEqual([
			"create 7 web/index.html true",
			"put 42 web/index.html",
			"put 42 web/index.js",
			"put 42 web/index.pck",
			"register 42 3",
			"complete 42 web/index.html",
		]);
		const upload = store.list().find((u) => u.id === id)!;
		expect(upload.status).toBe("done");
		expect(upload.files.every((f) => f.done && f.percent === 100)).toBe(true);
		expect(store.active()).toBe(false);
	});

	it("fails the whole build when a file's upload fails, naming the file", async () => {
		const t = recordingTransport({
			async put(_workId, buildId, { path }, _onProgress) {
				t.calls.push(`put ${buildId} ${path}`);
				throw new Error("Upload failed with status 403");
			},
		});
		const store = createWebBuildUploadStore(t.transport);
		store.start(7, pick(), INPUT);
		await tick();
		await tick();
		const [upload] = store.list();
		expect(upload.status).toBe("failed");
		expect(upload.error).toContain("web/index.html");
		expect(upload.error).toContain("403");
		// Registration never runs on a partial list.
		expect(t.calls).toEqual(["create 7 web/index.html true", "put 42 web/index.html"]);
	});

	it("fails before any file when the build unit cannot be created", async () => {
		const t = recordingTransport({
			async create() {
				t.calls.push("create");
				throw new Error("The build couldn't be started. Try again.");
			},
		});
		const store = createWebBuildUploadStore(t.transport);
		store.start(7, pick(), INPUT);
		await tick();
		expect(store.list()[0].status).toBe("failed");
		expect(store.list()[0].error).toContain("couldn't be started");
		expect(t.calls).toEqual(["create"]);
	});

	it("a cancel aborts the send and forgets the entry", async () => {
		let signal: AbortSignal | undefined;
		let release: () => void = () => {};
		const t = recordingTransport({
			put(_workId, _buildId, { path }, _onProgress, putSignal) {
				t.calls.push(`put 42 ${path}`);
				signal = putSignal;
				return new Promise((resolve) => {
					release = () =>
						resolve({ path, storageRef: `key-${path}`, fileSize: 6, contentType: "" });
				});
			},
		});
		const store = createWebBuildUploadStore(t.transport);
		const id = store.start(7, pick(), INPUT);
		await tick();
		expect(signal?.aborted).toBe(false);
		store.cancel(id);
		expect(signal?.aborted).toBe(true);
		expect(store.list()).toHaveLength(0);
		expect(store.active()).toBe(false);
		// The run's late answer lands on an entry that is gone; nothing registers it.
		release();
		await tick();
		expect(t.calls).toEqual(["create 7 web/index.html true", "put 42 web/index.html"]);
	});
});

describe("hosted build uploads through the shell transport", () => {
	const g = globalThis as { __ANTHERS_NATIVE__?: NativeRuntime };
	const text = (value: string) => new TextEncoder().encode(value);
	const jsonAnswer = (value: unknown, status = 200): NativeTransportResponse => ({
		status,
		headers: { "content-type": "application/json" },
		body: text(JSON.stringify(value)),
	});
	const throwingToken = () => {
		throw new Error("getToken must not be called when a transport is supplied");
	};

	afterEach(() => {
		delete g.__ANTHERS_NATIVE__;
	});

	it("puts a build file to storage through the transport with progress and no token read", async () => {
		const requests: NativeTransportRequest[] = [];
		const percents: number[] = [];
		g.__ANTHERS_NATIVE__ = {
			platform: "desktop",
			apiBaseUrl: "https://api.example",
			getToken: throwingToken,
			fetch: async (request) => {
				requests.push(request);
				request.onUploadProgress?.(25, 100);
				request.onUploadProgress?.(100, 100);
				return { status: 200, headers: {}, body: new Uint8Array(0) };
			},
		};

		await putToStorage(
			"https://storage.example/build/index.html?sig=EXAMPLE",
			file("web/index.html", "html"),
			{ "Content-Type": "text/html" },
			(p) => percents.push(p),
		);

		expect(requests).toHaveLength(1);
		expect(requests[0].method).toBe("PUT");
		expect(requests[0].url).toBe("https://storage.example/build/index.html?sig=EXAMPLE");
		expect(requests[0].auth).toBe("none");
		expect(requests[0].headers["Content-Type"]).toBe("text/html");
		expect(requests[0].body?.kind).toBe("blob");
		expect(percents).toEqual([25, 100]);
	});

	it("posts a direct build upload through the transport with the session and progress", async () => {
		const requests: NativeTransportRequest[] = [];
		const percents: number[] = [];
		g.__ANTHERS_NATIVE__ = {
			platform: "desktop",
			apiBaseUrl: "https://api.example",
			getToken: throwingToken,
			fetch: async (request) => {
				requests.push(request);
				request.onUploadProgress?.(50, 100);
				request.onUploadProgress?.(100, 100);
				return jsonAnswer({ key: "build-key" });
			},
		};

		const result = await directBuildUpload(
			"/api/web-builds/works/7/web-build/42/upload",
			file("web/index.html", "html"),
			"web/index.html",
			(p) => percents.push(p),
		);

		expect(result).toEqual({ key: "build-key" });
		expect(requests[0].method).toBe("POST");
		expect(requests[0].url).toBe("https://api.example/api/web-builds/works/7/web-build/42/upload");
		expect(requests[0].auth).toBe("session");
		const body = requests[0].body;
		expect(body?.kind).toBe("form");
		if (body?.kind === "form") {
			expect(body.entries).toContainEqual({
				kind: "field",
				name: "path",
				value: "web/index.html",
			});
			expect(body.entries.find((entry) => entry.kind === "file")).toMatchObject({
				kind: "file",
				name: "file",
				filename: "index.html",
			});
		}
		expect(percents).toEqual([50, 100]);
	});

	it("keeps the XHR error shape for a transport refusal or failure", async () => {
		g.__ANTHERS_NATIVE__ = {
			platform: "desktop",
			apiBaseUrl: "https://api.example",
			getToken: throwingToken,
			fetch: async (request) => {
				if (request.method === "PUT") {
					return { status: 403, headers: {}, body: new Uint8Array(0) };
				}
				throw new Error("Upload failed");
			},
		};

		await expect(
			putToStorage("https://storage.example/upload", file("web/index.html"), {}, () => {}),
		).rejects.toThrow("Upload failed with status 403");
		await expect(
			directBuildUpload(
				"/api/web-builds/works/7/web-build/42/upload",
				file("web/index.html"),
				"web/index.html",
				() => {},
			),
		).rejects.toThrow("Upload failed");
	});
});
