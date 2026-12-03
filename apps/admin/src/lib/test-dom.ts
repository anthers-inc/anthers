// SPDX-License-Identifier: Apache-2.0
/**
 * happy-dom, registered once for the admin app's behavior tests, before React DOM is
 * imported.
 *
 * 🚨 **This is a separate module for one reason: module evaluation order.** React DOM
 * decides at import time whether it is running in a browser, and with that decision
 * whether a text input's `input` event drives `onChange`; importing it before a document
 * exists leaves it on the `change`-event fallback for text inputs, and a controlled field
 * then never updates React state. A harness that registers the DOM in its own module body
 * is already too late for its own static `react-dom` import, so every harness imports this
 * module for its side effect and loads React DOM dynamically afterwards. That is how the
 * financial-plan and legal-page suites kept failing when a sibling render test registered
 * the window first.
 *
 * ⚠️ **One Bun process runs every test file in the repo**, so registering a DOM here is a
 * visible change to every suite that runs after this file. Two properties make it safe:
 * 1. Registration happens on the FIRST import of this module, and the network globals
 *    happy-dom would clobber (`fetch`, `Response`, `Request`, `Headers`, `crypto`,
 *    `performance`, …) are snapshotted BEFORE registration and re-pinned right after —
 *    the API suites' recording fetch fakes and webhook HMAC run on Bun's own
 *    implementations and never see happy-dom's. This module imports no React, so that is
 *    always before React DOM decides anything.
 * 2. `IS_REACT_ACT_ENVIRONMENT` is set here rather than in each test, because `act` warns
 *    (or worse, doesn't flush) without it outside a testing-framework harness.
 *
 * ⚠️ **This is the admin app's copy of `apps/web/src/components/payments/test-dom.ts`**,
 * which states the same reasoning for the web app. Each app keeps its own copy for the
 * reason the dev-port helper's docblock gives: `web-shared` is a browser bundle's package,
 * and one app's test infrastructure is not a dependency the other should inherit. The two
 * must move together if a pinned global changes; folding them into a shared testing module
 * is a call for whoever next needs a third copy, not something one slice decides for
 * another app's tests.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";

/**
 * The globals happy-dom's window would shadow and the rest of the suite needs to be
 * Bun's own. Re-pinned immediately after registration, before any test body runs.
 *
 * 🚨 Snapshotted as **property descriptors, not values**. Several of these are
 * getter-only properties on Bun's globalThis (`localStorage`, among others are
 * writable; `fetch` is own-writable), and a value-only repin through `Object.assign`
 * would THROW on a getter-only key — while a repin that only carried values would
 * strip custom getters other suites rely on. `Object.defineProperty` with the saved
 * descriptor restores each one to exactly what Bun had.
 */
const BUN_GLOBALS = [
	"fetch",
	"Response",
	"Request",
	"Headers",
	"FormData",
	// A multipart body is only accepted with Bun's own parts: a `File` or `Blob` built by
	// happy-dom came back as a 400 rather than an upload.
	"File",
	"Blob",
	"AbortController",
	// `AbortSignal` is the one that bit: a fetch given happy-dom's signal is refused by Bun's
	// own fetch, so any test that registered the DOM and then called an API route with
	// `AbortSignal.timeout` failed as an unreachable server. The controller alone is not
	// enough; the signal it hands out has to be Bun's too.
	"AbortSignal",
	"URL",
	"URLSearchParams",
	"crypto",
	"performance",
	"TextEncoder",
	"TextDecoder",
	"ReadableStream",
	"WritableStream",
	// Storage: the volume test (`transport/volume.test.ts`) stubs `globalThis.localStorage`
	// directly, which happy-dom's window makes a read-only accessor — restored here.
	"localStorage",
	"sessionStorage",
] as const;

/**
 * The marker every render helper in this repository agrees on.
 *
 * 🚨 **A second `GlobalRegistrator.register()` in one Bun process throws**, and every
 * suite in the repository shares that process — so whichever harness runs second joins the
 * DOM already registered rather than registering its own. It must also skip the re-pin
 * below: at that point the live globals are Bun's own again, and snapshotting them would
 * capture happy-dom's as the originals.
 *
 * A test file can also register directly, and does: the admin app's financial-plan test
 * checks `GlobalRegistrator.isRegistered` and registers at module load. That signal means
 * the same thing here — a DOM is already up and its registrant already re-pinned Bun's
 * globals — so both are checked before registering.
 */
const DOM_MARKER = "__ANTHERS_TEST_DOM__";

let registered = false;

/** Register happy-dom, or join the one another harness already registered. */
export function ensureDom(): void {
	if (registered) return;
	const globals = globalThis as {
		__ANTHERS_TEST_DOM__?: boolean;
		IS_REACT_ACT_ENVIRONMENT?: boolean;
	};
	if (globals[DOM_MARKER] || GlobalRegistrator.isRegistered) {
		globals.IS_REACT_ACT_ENVIRONMENT = true;
		globals[DOM_MARKER] = true;
		registered = true;
		return;
	}
	const descriptors = Object.fromEntries(
		BUN_GLOBALS.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
	);
	const hadKey = Object.fromEntries(BUN_GLOBALS.map((key) => [key, key in globalThis]));
	// A real page URL matters: `apiFetch` resolves its origin from `location`, so an
	// `about:blank` document sends relative URLs. Tests that fake `fetch` resolve those
	// against this same origin.
	GlobalRegistrator.register({ url: "http://localhost:3000/" });
	for (const key of BUN_GLOBALS) {
		const descriptor = descriptors[key] as PropertyDescriptor | undefined;
		// Absent on Bun before registration: delete whatever happy-dom left, so a test
		// probing `key in globalThis` sees the same answer it would have pre-DOM.
		if (!hadKey[key]) {
			delete (globalThis as Record<string, unknown>)[key];
		} else if (descriptor) {
			Object.defineProperty(globalThis, key, descriptor);
		}
	}
	globals.IS_REACT_ACT_ENVIRONMENT = true;
	globals[DOM_MARKER] = true;
	registered = true;
}

// The whole point of the module: the window is up before the importing harness evaluates
// React DOM.
ensureDom();
