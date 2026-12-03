// SPDX-License-Identifier: Apache-2.0
/**
 * Happy-dom, registered once for the admin page suites that mount a real page.
 *
 * The registration and the network-global restore are copied from the harness in
 * `apps/admin/src/pages/FinancialPlan.test.tsx`, which has the reasoning: happy-dom
 * shadows Bun's `fetch` and friends, and those globals must stay Bun's for the rest of
 * the suite. The registrator is process-wide, so this module adopts an existing window
 * rather than registering a second one.
 *
 * Test-only: no app module imports this file. It exists so a new page test can call
 * `import "../lib/test-dom";` and mount React without repeating the registration block.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";

/** The globals happy-dom's window would shadow and the rest of the suite needs to be Bun's own. */
const BUN_GLOBALS = [
	"fetch",
	"Response",
	"Request",
	"Headers",
	"FormData",
	"File",
	"Blob",
	"AbortController",
	"AbortSignal",
	"URL",
	"URLSearchParams",
	"crypto",
	"performance",
	"TextEncoder",
	"TextDecoder",
	"ReadableStream",
	"WritableStream",
	"localStorage",
	"sessionStorage",
] as const;

if (!GlobalRegistrator.isRegistered) {
	const descriptors = Object.fromEntries(
		BUN_GLOBALS.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
	);
	const hadKey = Object.fromEntries(BUN_GLOBALS.map((key) => [key, key in globalThis]));

	GlobalRegistrator.register({ width: 1200, height: 900 });

	for (const key of BUN_GLOBALS) {
		const descriptor = descriptors[key] as PropertyDescriptor | undefined;
		if (!hadKey[key]) {
			delete (globalThis as Record<string, unknown>)[key];
		} else if (descriptor) {
			Object.defineProperty(globalThis, key, descriptor);
		}
	}
}

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
