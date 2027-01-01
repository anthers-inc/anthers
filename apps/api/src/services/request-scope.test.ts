// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "bun:test";
import { forgetRequestReads, memoizeRequestRead, runInRequestScope } from "./request-scope.js";

describe("the request-scoped read cache", () => {
	it("shares one promise for repeated reads of the same key", async () => {
		await runInRequestScope(async () => {
			let loads = 0;
			let release!: (value: string) => void;
			const pending = memoizeRequestRead(
				"viewer:1",
				() =>
					new Promise<string>((resolve) => {
						loads += 1;
						release = resolve;
					}),
			);
			const second = memoizeRequestRead("viewer:1", async () => {
				loads += 1;
				return "second";
			});
			expect(second).toBe(pending);
			release("first");
			expect(await pending).toBe("first");
			expect(await second).toBe("first");
			expect(await memoizeRequestRead("viewer:1", async () => "third")).toBe("first");
			expect(loads).toBe(1);
		});
	});

	it("propagates its scope across awaits and separates requests", async () => {
		const first = await runInRequestScope(async () => {
			const value = await memoizeRequestRead("prefs:1", async () => {
				await Promise.resolve();
				return "request-one";
			});
			await Promise.resolve();
			return {
				value,
				again: await memoizeRequestRead("prefs:1", async () => "should not run"),
			};
		});
		const second = await runInRequestScope(() =>
			memoizeRequestRead("prefs:1", async () => "request-two"),
		);
		expect(first).toEqual({ value: "request-one", again: "request-one" });
		expect(second).toBe("request-two");
	});

	it("drops only matching keys when a write invalidates them", async () => {
		await runInRequestScope(async () => {
			let prefs = "old";
			let policyLoads = 0;
			expect(await memoizeRequestRead("content-preferences:7", async () => prefs)).toBe("old");
			expect(await memoizeRequestRead("parental-policy:7", async () => `p${++policyLoads}`)).toBe(
				"p1",
			);
			prefs = "new";
			expect(await memoizeRequestRead("content-preferences:7", async () => prefs)).toBe("old");
			forgetRequestReads("content-preferences:7");
			expect(await memoizeRequestRead("content-preferences:7", async () => prefs)).toBe("new");
			expect(await memoizeRequestRead("parental-policy:7", async () => `p${++policyLoads}`)).toBe(
				"p1",
			);
			expect(policyLoads).toBe(1);
		});
	});

	it("does not cache a failed read so the next read can retry", async () => {
		await runInRequestScope(async () => {
			let attempts = 0;
			const read = () =>
				memoizeRequestRead("viewer:9", async () => {
					attempts += 1;
					if (attempts === 1) throw new Error("temporary");
					return "ok";
				});
			await expect(read()).rejects.toThrow("temporary");
			expect(await read()).toBe("ok");
			expect(attempts).toBe(2);
		});
	});

	it("does ordinary reads outside a request scope", async () => {
		let loads = 0;
		const read = () =>
			memoizeRequestRead("viewer:anonymous", async () => {
				loads += 1;
				return "loaded";
			});
		expect(await read()).toBe("loaded");
		expect(await read()).toBe("loaded");
		expect(loads).toBe(2);
	});
});
