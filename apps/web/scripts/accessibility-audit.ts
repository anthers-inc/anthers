// SPDX-License-Identifier: Apache-2.0
/**
 * Accessibility audit for the anthers.org web app.
 *
 * Walks a fixed list of routes signed out, signed in as the ordinary user, and signed in as
 * a creator — each in the light and dark themes at desktop and phone widths. On every page
 * it runs axe-core's default ruleset and a keyboard Tab walk, then writes:
 *
 *   .tmp/a11y/results.json   everything, machine-readable
 *   .tmp/a11y/summary.md     findings grouped by rule or check
 *
 * Run it through `make accessibility-audit`, which starts a disposable browser session and
 * takes the heavy-run lock. A direct run inside a session works too:
 *
 *   cd apps/web && bun run ../../scripts/session.ts browser -- bun run scripts/accessibility-audit.ts
 *
 * The exit code is non-zero only when the audit could not run; findings are its product.
 */

import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { db } from "@anthers/db/client";
import {
	GAUNTLET_CREATOR_EMAIL,
	GAUNTLET_POSTS,
	GAUNTLET_WALKER_EMAIL,
	gauntletHandle,
} from "@anthers/db/gauntlet";
import { MEDIA_FIXTURE_USERNAME, mediaFixtureWork } from "@anthers/db/media-fixture";
import { stripeConnectAccounts, users, works } from "@anthers/db/schema";
import { profileUrl } from "@anthers/web-shared/profile";
import {
	type Browser,
	type BrowserContext,
	type CDPSession,
	chromium,
	type Page,
} from "@playwright/test";
import { and, eq } from "drizzle-orm";
import { createSession } from "../../api/src/services/auth";

const WEB_ROOT = resolve(import.meta.dir, "..");
const API_ROOT = resolve(WEB_ROOT, "../api");
const REPO_ROOT = resolve(WEB_ROOT, "../..");
const OUT_DIR = resolve(REPO_ROOT, ".tmp/a11y");
const PORT = Number(process.env.PREVIEW_PORT ?? 4173);
const API_PORT = Number(process.env.API_PORT ?? 8000);
const BASE = `http://localhost:${PORT}`;
const API_URL = `http://localhost:${API_PORT}`;
const AXE_PATH = createRequire(import.meta.url).resolve("axe-core");

const THEMES = ["light", "dark"] as const;
const VIEWPORTS = [
	{ name: "desktop", width: 1440, height: 900 },
	{ name: "phone", width: 390, height: 844 },
] as const;
const MAX_TAB_PRESSES = 60;
const CONCURRENCY = Number(process.env.A11Y_CONCURRENCY ?? 4);

type Theme = (typeof THEMES)[number];
type Viewport = (typeof VIEWPORTS)[number];
type Role = "public" | "walker" | "creator";

interface RouteSpec {
	id: string;
	label: string;
	role: Role;
	path: string;
}

interface FocusExample {
	selector: string;
	name: string;
}

interface AxeFinding {
	id: string;
	impact: string;
	help: string;
	nodes: number;
	examples: FocusExample[];
}

interface AxeResult {
	violations: AxeFinding[];
	incomplete: AxeFinding[];
}

interface RawAxeNode {
	target: unknown;
	html: string;
}

interface RawAxeRule {
	id: string;
	impact: string | null;
	help: string;
	nodes: RawAxeNode[];
}

interface WalkFocus {
	kind: "element";
	id: number;
	tag: string;
	role: string | null;
	name: string;
	selector: string;
	focusVisible: boolean;
	hasIndicator: boolean;
	indicatorParts: { outlineDrawn: boolean; shadowChanged: boolean; borderChanged: boolean };
	rect: { x: number; y: number; width: number; height: number };
	inViewport: boolean;
	scrollY: number;
	isSkipLink: boolean;
}

interface WalkBody {
	kind: "body";
}

type WalkRead = WalkFocus | WalkBody;

interface SkipLinkInfo {
	exists: boolean;
	count: number;
	text: string;
	href: string;
}

interface A11yWalkApi {
	captureBaseline(): number;
	readFocus(): WalkRead;
	skipLinks(): SkipLinkInfo;
}

interface FocusStop {
	index: number;
	tag: string;
	role: string | null;
	name: string;
	selector: string;
	focusVisible: boolean;
	hasIndicator: boolean;
	indicatorParts: { outlineDrawn: boolean; shadowChanged: boolean; borderChanged: boolean };
	inViewport: boolean;
	scrolled: boolean;
	scrollY: number;
	isSkipLink: boolean;
	rect: { x: number; y: number; width: number; height: number };
	flags: string[];
}

interface KeyboardResult {
	skipLink: SkipLinkInfo & { firstStop: boolean };
	presses: number;
	stopped: "cycle" | "max" | "body";
	focusableCount: number;
	stops: FocusStop[];
	trapped: boolean;
	trap: { cycleStart: number; cycleLength: number; elements: string[] } | null;
	flags: {
		noRole: boolean;
		noName: boolean;
		noIndicator: boolean;
		outsideViewport: boolean;
		skipLinkMissing: boolean;
		skipLinkNotFirst: boolean;
		trapped: boolean;
	};
}

interface RunResult {
	route: RouteSpec;
	theme: Theme;
	viewport: Viewport;
	finalUrl: string;
	title: string;
	axe: AxeResult;
	keyboard: KeyboardResult | null;
	error?: string;
}

interface FindingExample {
	routeId: string;
	routePath: string;
	theme: string;
	viewport: string;
	detail: string;
}

interface FindingGroup {
	key: string;
	kind: "violation" | "incomplete" | "keyboard";
	name: string;
	help: string;
	impact: string;
	routes: Map<string, FindingExample>;
	occurrences: number;
	ruleRuns: number;
}

function fail(message: string): never {
	throw new Error(message);
}

async function runCommand(command: string[], cwd: string, label: string): Promise<void> {
	console.log(`[a11y] ${label}…`);
	const proc = Bun.spawn(command, { cwd, stdout: "inherit", stderr: "inherit" });
	const code = await proc.exited;
	if (code !== 0) fail(`${label} exited with code ${code}`);
}

async function waitForServer(url: string, timeoutMs: number): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		try {
			if ((await fetch(url, { signal: AbortSignal.timeout(2000) })).ok) return;
		} catch {}
		await Bun.sleep(250);
	}
	fail(`server never came up at ${url}`);
}

function sessionCookie(token: string) {
	return {
		name: "session",
		value: token,
		domain: "localhost",
		path: "/",
		expires: Math.floor(Date.now() / 1000) + 3600,
		httpOnly: true,
		secure: false,
		sameSite: "Lax" as const,
	};
}

async function seedFixtures(): Promise<{
	walkerToken: string;
	creatorToken: string;
	mediaHandle: string;
	cartSeeded: boolean;
}> {
	await runCommand(
		["bun", "run", "db:gauntlet", "--ensure-walker"],
		REPO_ROOT,
		"seeding the gauntlet fixture",
	);
	await runCommand(["bun", "run", "db:media-fixture"], REPO_ROOT, "seeding the media fixture");

	const [creator] = await db
		.select({ id: users.id })
		.from(users)
		.where(eq(users.email, GAUNTLET_CREATOR_EMAIL))
		.limit(1);
	if (!creator) fail("the gauntlet creator was not seeded");
	const [walker] = await db
		.select({ id: users.id })
		.from(users)
		.where(eq(users.email, GAUNTLET_WALKER_EMAIL))
		.limit(1);
	if (!walker) fail("the gauntlet walker was not seeded");

	// Give the creator completed payout setup the way the e2e setup project does, so the
	// The creator side's Payments and Analytics surfaces render their real state rather than a setup hint.
	await db
		.insert(stripeConnectAccounts)
		.values({
			userId: creator.id,
			stripeAccountId:
				process.env.GAUNTLET_STRIPE_ACCOUNT?.trim() ||
				`acct_test_${creator.id}_${crypto.randomUUID().slice(0, 8)}`,
			onboardingComplete: true,
			payoutsEnabled: true,
			chargesEnabled: true,
		})
		.onConflictDoUpdate({
			target: stripeConnectAccounts.userId,
			set: { onboardingComplete: true, payoutsEnabled: true, chargesEnabled: true },
		});

	const walkerToken = await createSession(walker.id, null, "anthers a11y audit walker");
	const creatorToken = await createSession(creator.id, null, "anthers a11y audit creator");
	const mediaHandle = await gauntletHandle(API_URL, MEDIA_FIXTURE_USERNAME);

	// Open the walker's cart with one purchasable Work so the cart page renders its real
	// contents rather than the empty state.
	let cartSeeded = false;
	const paidPost = GAUNTLET_POSTS.find((post) => post.slug.endsWith("paid-download"));
	if (paidPost) {
		const [paidWork] = await db
			.select({ id: works.id })
			.from(works)
			.where(and(eq(works.creatorId, creator.id), eq(works.slug, paidPost.slug)))
			.limit(1);
		if (paidWork) {
			const res = await fetch(`${API_URL}/api/payments/cart/items`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Cookie: `session=${walkerToken}`,
					Origin: BASE,
				},
				body: JSON.stringify({ workId: paidWork.id }),
			});
			cartSeeded = res.ok;
			if (!res.ok) console.warn(`[a11y] could not seed the cart (status ${res.status})`);
		}
	}

	return { walkerToken, creatorToken, mediaHandle, cartSeeded };
}

function auditRoutes(mediaHandle: string, workPath: string): RouteSpec[] {
	const profilePath = profileUrl(mediaHandle);
	return [
		{ id: "public-home", label: "Home", role: "public", path: "/" },
		{ id: "public-login", label: "Log in", role: "public", path: "/login" },
		{
			id: "public-subscribe",
			label: "Subscribe (redirects to signup)",
			role: "public",
			path: "/subscribe",
		},
		{ id: "public-about", label: "About", role: "public", path: "/about" },
		{ id: "public-creator-profile", label: "Creator profile", role: "public", path: profilePath },
		{ id: "public-work", label: "Work page", role: "public", path: workPath },
		{ id: "public-404", label: "Not found", role: "public", path: "/this-page-does-not-exist" },

		{ id: "walker-discovery", label: "Discovery", role: "walker", path: "/discovery" },
		{ id: "walker-library", label: "Library", role: "walker", path: "/library" },
		{ id: "walker-notifications", label: "Notifications", role: "walker", path: "/notifications" },
		{ id: "walker-settings", label: "Settings", role: "walker", path: "/settings" },
		{ id: "walker-support", label: "Support", role: "walker", path: "/support" },
		{ id: "walker-work", label: "Work page (signed in)", role: "walker", path: workPath },
		{ id: "walker-cart", label: "Cart", role: "walker", path: "/cart" },

		{ id: "creator-works", label: "Creator Works", role: "creator", path: "/creator/works" },
		{
			id: "creator-works-new",
			label: "Creator new Work",
			role: "creator",
			path: "/creator/works/new",
		},
		{
			id: "creator-projects",
			label: "Creator Projects",
			role: "creator",
			path: "/creator/projects",
		},
		{ id: "creator-posts", label: "Creator Posts", role: "creator", path: "/creator/posts" },
		{
			id: "creator-payments",
			label: "Creator Payments",
			role: "creator",
			path: "/creator/payments",
		},
		{
			id: "creator-analytics",
			label: "Creator Analytics",
			role: "creator",
			path: "/creator/analytics",
		},
		{
			id: "creator-settings",
			label: "Creator Settings (Communications)",
			role: "creator",
			path: "/creator/settings",
		},
		{
			id: "creator-settings-atproto",
			label: "Creator Settings (ATProto)",
			role: "creator",
			path: "/creator/settings?tab=atproto",
		},
		{
			id: "creator-settings-collabs",
			label: "Creator Settings (Collabs)",
			role: "creator",
			path: "/creator/settings?tab=collabs",
		},
	];
}

async function createContext(
	browser: Browser,
	token: string | null,
	theme: Theme,
): Promise<BrowserContext> {
	const context = await browser.newContext({
		reducedMotion: "reduce",
		viewport: { width: 1440, height: 900 },
	});
	if (token) await context.addCookies([sessionCookie(token)]);
	await context.addInitScript((themeValue: string) => {
		try {
			window.localStorage.setItem("anthers_theme", themeValue);
		} catch {}
	}, theme);
	return context;
}

async function settlePage(page: Page): Promise<void> {
	await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
	let lastUrl = page.url();
	for (let round = 0; round < 15; round++) {
		await page.waitForTimeout(200);
		const currentUrl = page.url();
		if (currentUrl !== lastUrl) {
			lastUrl = currentUrl;
			await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
			continue;
		}
		break;
	}
	await page
		.waitForFunction(
			() => {
				return ![...document.querySelectorAll(".skeleton")].some((node) => {
					const rect = node.getBoundingClientRect();
					if (rect.width === 0 || rect.height === 0) return false;
					return getComputedStyle(node).visibility !== "hidden";
				});
			},
			null,
			{ timeout: 10_000 },
		)
		.catch(() => {});
	await page.evaluate(async () => {
		try {
			await document.fonts.ready;
		} catch {}
		const step = Math.max(window.innerHeight * 0.8, 400);
		const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
		let y = 0;
		for (let i = 0; i < 80; i++) {
			window.scrollTo(0, y);
			await sleep(120);
			const height = document.documentElement.scrollHeight;
			if (y + window.innerHeight >= height) break;
			y = Math.min(y + step, height);
		}
		window.scrollTo(0, document.documentElement.scrollHeight);
		await sleep(200);
		window.scrollTo(0, 0);
		await sleep(150);
	});
	await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});
	await page.waitForTimeout(150);
}

async function runAxe(page: Page): Promise<AxeResult> {
	await page.addScriptTag({ path: AXE_PATH });
	return page.evaluate(async (maxExamples: number) => {
		function selectorFromTarget(target: unknown): string {
			if (Array.isArray(target)) {
				return target
					.map((part) => (Array.isArray(part) ? part.map(String).join(" ") : String(part)))
					.join(" >>> ");
			}
			return String(target ?? "");
		}
		const axeWindow = window as unknown as {
			axe?: {
				run: (
					context: Document,
					options?: { resultTypes?: string[] },
				) => Promise<{ violations: RawAxeRule[]; incomplete: RawAxeRule[] }>;
				commons?: { text?: { accessibleText?: (el: Element) => string } };
			};
		};
		const axe = axeWindow.axe;
		if (!axe) throw new Error("axe-core did not load");
		const raw = await axe.run(document, { resultTypes: ["violations", "incomplete"] });

		function exampleFor(node: RawAxeNode): FocusExample {
			const selector = selectorFromTarget(node.target);
			let name = "";
			try {
				const firstTarget =
					Array.isArray(node.target) && typeof node.target[0] === "string"
						? node.target[0]
						: selector;
				const element = firstTarget ? document.querySelector(firstTarget) : null;
				if (element) {
					name = axe?.commons?.text?.accessibleText?.(element)?.trim() ?? "";
					if (!name) name = (element.textContent ?? "").replace(/\s+/g, " ").trim();
				}
			} catch {}
			if (!name) name = node.html.replace(/\s+/g, " ").slice(0, 140);
			return { selector, name };
		}

		function mapRule(rule: RawAxeRule): AxeFinding {
			return {
				id: rule.id,
				impact: rule.impact ?? "unknown",
				help: rule.help,
				nodes: rule.nodes.length,
				examples: rule.nodes.slice(0, maxExamples).map(exampleFor),
			};
		}

		return {
			violations: raw.violations.map(mapRule),
			incomplete: raw.incomplete.map(mapRule),
		};
	}, 3);
}

async function installWalkHelpers(page: Page): Promise<void> {
	await page.evaluate(() => {
		const baseline = new WeakMap<Element, Record<string, string>>();
		const ids = new WeakMap<Element, number>();
		let sequence = 0;

		const outlineProps = ["outlineStyle", "outlineWidth", "outlineColor", "outlineOffset"] as const;
		const borderProps = [
			"borderTopStyle",
			"borderTopWidth",
			"borderTopColor",
			"borderRightStyle",
			"borderRightWidth",
			"borderRightColor",
			"borderBottomStyle",
			"borderBottomWidth",
			"borderBottomColor",
			"borderLeftStyle",
			"borderLeftWidth",
			"borderLeftColor",
		] as const;

		const styleOf = (element: Element): Record<string, string> => {
			const computed = getComputedStyle(element);
			const out: Record<string, string> = {
				outlineStyle: computed.outlineStyle,
				outlineWidth: computed.outlineWidth,
				outlineColor: computed.outlineColor,
				outlineOffset: computed.outlineOffset,
				boxShadow: computed.boxShadow,
			};
			for (const prop of borderProps) out[prop] = computed[prop];
			return out;
		};

		const focusableSelector =
			'a[href], area[href], button, input:not([type="hidden"]), select, textarea, iframe, object, embed, summary, [tabindex], [contenteditable], audio[controls], video[controls]';

		const isFocusable = (element: Element): boolean => {
			if ((element as HTMLInputElement).disabled) return false;
			if ((element as HTMLElement).tabIndex < 0) return false;
			if (element.closest("[inert]")) return false;
			if (element.getClientRects().length === 0) return false;
			const computed = getComputedStyle(element);
			return computed.visibility !== "hidden" && computed.display !== "none";
		};

		const cssPath = (element: Element): string => {
			if (element.id) return `#${CSS.escape(element.id)}`;
			const parts: string[] = [];
			let node: Element | null = element;
			while (node && node !== document.documentElement) {
				let part = node.tagName.toLowerCase();
				if (node.id) {
					part += `#${CSS.escape(node.id)}`;
					parts.unshift(part);
					break;
				}
				const className =
					typeof (node as HTMLElement).className === "string"
						? (node as HTMLElement).className
						: "";
				const classes = className
					.trim()
					.split(/\s+/)
					.filter((name) => name && /^[A-Za-z_][\w-]*$/.test(name))
					.slice(0, 2);
				for (const name of classes) part += `.${name}`;
				const parent: Element | null = node.parentElement;
				if (parent) {
					const siblings = [...parent.children].filter((child) => child.tagName === node?.tagName);
					if (siblings.length > 1) {
						part += `:nth-of-type(${siblings.indexOf(node) + 1})`;
					}
				}
				parts.unshift(part);
				node = parent;
			}
			return parts.join(" > ");
		};

		const fallbackRole = (element: Element): string | null => {
			const explicit = element.getAttribute("role");
			if (explicit) return explicit.split(/\s+/)[0] ?? null;
			const tag = element.tagName.toLowerCase();
			if (tag === "a" && element.hasAttribute("href")) return "link";
			if (tag === "button" || tag === "summary") return "button";
			if (tag === "textarea") return "textbox";
			if (tag === "select") return "combobox";
			if (tag === "input") {
				const type = (element.getAttribute("type") ?? "text").toLowerCase();
				if (type === "checkbox" || type === "radio") return type;
				if (type === "range") return "slider";
				if (type === "number") return "spinbutton";
				if (["button", "submit", "reset", "file", "image"].includes(type)) return "button";
				if (type === "search") return "searchbox";
				if (type !== "hidden") return "textbox";
			}
			if (tag === "img") return "img";
			if (/^h[1-6]$/.test(tag)) return "heading";
			return null;
		};

		const fallbackName = (element: Element): string => {
			const ariaLabel = element.getAttribute("aria-label");
			if (ariaLabel?.trim()) return ariaLabel.trim();
			const labelledBy = element.getAttribute("aria-labelledby");
			if (labelledBy) {
				const text = labelledBy
					.split(/\s+/)
					.map((id) => document.getElementById(id)?.textContent ?? "")
					.join(" ")
					.replace(/\s+/g, " ")
					.trim();
				if (text) return text;
			}
			const tag = element.tagName.toLowerCase();
			if (tag === "img") return element.getAttribute("alt")?.trim() ?? "";
			if (tag === "input" || tag === "textarea" || tag === "select") {
				const labels = (element as HTMLInputElement).labels;
				if (labels && labels.length > 0) {
					const labelText = [...labels]
						.map((label) => label.textContent ?? "")
						.join(" ")
						.replace(/\s+/g, " ")
						.trim();
					if (labelText) return labelText;
				}
				const ancestor = element.closest("label");
				if (ancestor) {
					const text = (ancestor.textContent ?? "").replace(/\s+/g, " ").trim();
					if (text) return text;
				}
				const id = element.getAttribute("id");
				const forLabels = id
					? [...document.querySelectorAll(`label[for="${CSS.escape(id)}"]`)]
					: [];
				const forText = forLabels
					.map((label) => label.textContent ?? "")
					.join(" ")
					.replace(/\s+/g, " ")
					.trim();
				if (forText) return forText;
				return (element.getAttribute("placeholder") ?? element.getAttribute("title") ?? "").trim();
			}
			const text = (element.textContent ?? "").replace(/\s+/g, " ").trim();
			if (text) return text;
			const imageAlt = [...element.querySelectorAll("img[alt]")]
				.map((image) => image.getAttribute("alt") ?? "")
				.join(" ")
				.replace(/\s+/g, " ")
				.trim();
			if (imageAlt) return imageAlt;
			return (element.getAttribute("title") ?? "").trim();
		};

		const isSkipLink = (element: Element): boolean => {
			if (element.tagName.toLowerCase() !== "a") return false;
			const href = element.getAttribute("href") ?? "";
			if (!href.startsWith("#")) return false;
			const text =
				`${element.textContent ?? ""} ${element.getAttribute("aria-label") ?? ""}`.toLowerCase();
			const target = href.slice(1).toLowerCase();
			if (/skip/.test(text) || /skip/.test(href)) return true;
			return ["main", "main-content", "content"].includes(target) && /to/.test(text);
		};

		const captureBaseline = (): number => {
			let count = 0;
			for (const element of document.querySelectorAll(focusableSelector)) {
				if (!isFocusable(element)) continue;
				count++;
				if (!baseline.has(element)) baseline.set(element, styleOf(element));
			}
			return count;
		};

		const readFocus = (): WalkRead => {
			const element = document.activeElement;
			if (!element || element === document.body || element === document.documentElement) {
				return { kind: "body" };
			}
			let id = ids.get(element);
			if (id === undefined) {
				sequence += 1;
				id = sequence;
				ids.set(element, id);
			}
			const baselineStyles = baseline.get(element) ?? null;
			const focusedStyles = styleOf(element);
			const axeWindow = window as unknown as {
				axe?: {
					commons?: {
						aria?: { getRole?: (node: Element) => string | null };
						text?: { accessibleText?: (node: Element) => string };
					};
				};
			};
			let role: string | null = null;
			try {
				role = axeWindow.axe?.commons?.aria?.getRole?.(element) ?? null;
			} catch {}
			if (!role) role = fallbackRole(element);
			let name = "";
			try {
				name = axeWindow.axe?.commons?.text?.accessibleText?.(element)?.trim() ?? "";
			} catch {}
			if (!name) name = fallbackName(element);
			const focusVisible = element.matches(":focus-visible");
			const rect = element.getBoundingClientRect();
			const inViewport =
				rect.width > 0 &&
				rect.height > 0 &&
				rect.bottom > 0 &&
				rect.top < window.innerHeight &&
				rect.right > 0 &&
				rect.left < window.innerWidth;
			const changed = (prop: string) =>
				baselineStyles ? focusedStyles[prop] !== baselineStyles[prop] : false;
			const outlineDrawn =
				focusedStyles.outlineStyle !== "none" &&
				Number.parseFloat(focusedStyles.outlineWidth) > 0 &&
				(baselineStyles ? outlineProps.some(changed) || focusVisible : true);
			const shadowChanged = baselineStyles
				? changed("boxShadow") && focusedStyles.boxShadow !== "none"
				: focusedStyles.boxShadow !== "none";
			const borderChanged = baselineStyles ? borderProps.some(changed) : false;
			return {
				kind: "element",
				id,
				tag: element.tagName.toLowerCase(),
				role,
				name,
				selector: cssPath(element),
				focusVisible,
				hasIndicator: outlineDrawn || shadowChanged || borderChanged,
				indicatorParts: { outlineDrawn, shadowChanged, borderChanged },
				rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
				inViewport,
				scrollY: window.scrollY,
				isSkipLink: isSkipLink(element),
			};
		};

		const skipLinks = (): SkipLinkInfo => {
			const matches = [...document.querySelectorAll('a[href^="#"]')].filter(isSkipLink);
			const first = matches[0];
			return {
				exists: matches.length > 0,
				count: matches.length,
				text: first ? (first.textContent ?? "").replace(/\s+/g, " ").trim() : "",
				href: first ? (first.getAttribute("href") ?? "") : "",
			};
		};

		(window as unknown as { __a11yWalk?: A11yWalkApi }).__a11yWalk = {
			captureBaseline,
			readFocus,
			skipLinks,
		};
	});
}

async function readAccessibilityNode(
	cdp: CDPSession,
): Promise<{ found: boolean; role: string | null; name: string }> {
	try {
		const { result } = await cdp.send("Runtime.evaluate", {
			expression: "document.activeElement",
			objectGroup: "a11y-walk",
		});
		if (!result.objectId) return { found: false, role: null, name: "" };
		const tree = await cdp.send("Accessibility.getPartialAXTree", {
			objectId: result.objectId,
			fetchRelatives: false,
		});
		const node = tree.nodes[0];
		if (!node) return { found: false, role: null, name: "" };
		const rawRole = node.role?.value ?? null;
		const role = rawRole && !["generic", "none", "presentation"].includes(rawRole) ? rawRole : null;
		return {
			found: true,
			role,
			name: (node.name?.value ?? "").trim(),
		};
	} catch {
		return { found: false, role: null, name: "" };
	}
}

async function walkKeyboard(page: Page): Promise<KeyboardResult> {
	await installWalkHelpers(page);
	const cdp = await page.context().newCDPSession(page);
	const initial = await page.evaluate(() => {
		const walk = (window as unknown as { __a11yWalk?: A11yWalkApi }).__a11yWalk;
		if (!walk) throw new Error("keyboard walk helpers missing");
		window.scrollTo(0, 0);
		const active = document.activeElement;
		if (active instanceof HTMLElement) active.blur();
		const focusableCount = walk.captureBaseline();
		const skipLink = walk.skipLinks();
		return { focusableCount, skipLink };
	});

	const stops: FocusStop[] = [];
	const seen = new Map<number, number>();
	let presses = 0;
	let stopped: KeyboardResult["stopped"] = "max";
	let trapped = false;
	let trap: KeyboardResult["trap"] = null;
	let bodyHits = 0;
	let previousScrollY = await page.evaluate(() => window.scrollY);

	try {
		for (let press = 1; press <= MAX_TAB_PRESSES; press++) {
			await page.evaluate(() => {
				(window as unknown as { __a11yWalk?: A11yWalkApi }).__a11yWalk?.captureBaseline();
			});
			await page.keyboard.press("Tab");
			presses = press;
			const read = await page.evaluate(() => {
				const walk = (window as unknown as { __a11yWalk?: A11yWalkApi }).__a11yWalk;
				if (!walk) throw new Error("keyboard walk helpers missing");
				return walk.readFocus();
			});
			if (read.kind === "body") {
				bodyHits += 1;
				if (bodyHits >= 2) {
					stopped = "body";
					break;
				}
				continue;
			}
			const accessible = await readAccessibilityNode(cdp);
			if (accessible.found) {
				read.role = accessible.role;
				read.name = accessible.name;
			}
			const flags: string[] = [];
			if (!read.role) flags.push("no-role");
			if (!read.name) flags.push("no-accessible-name");
			if (!read.hasIndicator) flags.push("focus-not-visible");
			if (!read.inViewport) flags.push("outside-viewport");
			const stop: FocusStop = {
				index: stops.length,
				tag: read.tag,
				role: read.role,
				name: read.name,
				selector: read.selector,
				focusVisible: read.focusVisible,
				hasIndicator: read.hasIndicator,
				indicatorParts: read.indicatorParts,
				inViewport: read.inViewport,
				scrolled: read.scrollY !== previousScrollY,
				scrollY: read.scrollY,
				isSkipLink: read.isSkipLink,
				rect: read.rect,
				flags,
			};
			previousScrollY = read.scrollY;
			const prior = seen.get(read.id);
			if (prior !== undefined) {
				const cycleLength = stops.length - prior;
				stopped = "cycle";
				if (cycleLength <= 3 && initial.focusableCount > cycleLength) {
					trapped = true;
					trap = {
						cycleStart: prior,
						cycleLength,
						elements: stops
							.slice(prior, stops.length)
							.map((entry) => `${entry.role ?? "?"}:${entry.name || entry.tag}`),
					};
				}
				break;
			}
			seen.set(read.id, stops.length);
			stops.push(stop);
		}
		await cdp.send("Runtime.releaseObjectGroup", { objectGroup: "a11y-walk" }).catch(() => {});
	} finally {
		await cdp.detach().catch(() => {});
	}

	const skipLink = {
		...initial.skipLink,
		firstStop: stops[0]?.isSkipLink ?? false,
	};
	return {
		skipLink,
		presses,
		stopped,
		focusableCount: initial.focusableCount,
		stops,
		trapped,
		trap,
		flags: {
			noRole: stops.some((stop) => stop.flags.includes("no-role")),
			noName: stops.some((stop) => stop.flags.includes("no-accessible-name")),
			noIndicator: stops.some((stop) => stop.flags.includes("focus-not-visible")),
			outsideViewport: stops.some((stop) => stop.flags.includes("outside-viewport")),
			skipLinkMissing: !initial.skipLink.exists,
			skipLinkNotFirst: initial.skipLink.exists && !(stops[0]?.isSkipLink ?? false),
			trapped,
		},
	};
}

async function auditRun(
	context: BrowserContext,
	route: RouteSpec,
	theme: Theme,
	viewport: Viewport,
): Promise<RunResult> {
	const page = await context.newPage();
	try {
		await page.setViewportSize({ width: viewport.width, height: viewport.height });
		await page.goto(`${BASE}${route.path}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
		await settlePage(page);
		await page.evaluate((themeValue: string) => {
			if (document.documentElement.getAttribute("data-theme") !== themeValue) {
				document.documentElement.setAttribute("data-theme", themeValue);
			}
		}, theme);
		const finalUrl = page.url();
		const title = await page.title();
		const axe = await runAxe(page);
		const keyboard = await walkKeyboard(page);
		return { route, theme, viewport, finalUrl, title, axe, keyboard };
	} finally {
		await page.close();
	}
}

function emptyAxe(): AxeResult {
	return { violations: [], incomplete: [] };
}

function markdownCell(value: string): string {
	return value.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
}

function truncate(value: string, length = 140): string {
	return value.length > length ? `${value.slice(0, length - 1)}…` : value;
}

function buildGroups(runs: RunResult[]): FindingGroup[] {
	const groups = new Map<string, FindingGroup>();
	const addGroup = (
		key: string,
		kind: FindingGroup["kind"],
		name: string,
		help: string,
		impact: string,
	): FindingGroup => {
		let group = groups.get(key);
		if (!group) {
			group = {
				key,
				kind,
				name,
				help,
				impact,
				routes: new Map(),
				occurrences: 0,
				ruleRuns: 0,
			};
			groups.set(key, group);
		}
		return group;
	};

	const addAxe = (run: RunResult, kind: "violation" | "incomplete", finding: AxeFinding) => {
		const group = addGroup(
			`axe:${kind}:${finding.id}`,
			kind,
			finding.id,
			finding.help,
			finding.impact,
		);
		group.occurrences += finding.nodes;
		group.ruleRuns += 1;
		if (!group.routes.has(run.route.id)) {
			const example = finding.examples[0];
			group.routes.set(run.route.id, {
				routeId: run.route.id,
				routePath: run.route.path,
				theme: run.theme,
				viewport: run.viewport.name,
				detail: example
					? `${example.selector}${example.name ? ` — ${truncate(example.name, 60)}` : ""}`
					: "(no node example)",
			});
		}
	};

	const addKeyboard = (
		run: RunResult,
		key: string,
		name: string,
		help: string,
		impact: string,
		detail: string,
		count = 1,
	) => {
		const group = addGroup(`keyboard:${key}`, "keyboard", name, help, impact);
		group.occurrences += count;
		if (count > 0) group.ruleRuns += 1;
		if (!group.routes.has(run.route.id)) {
			group.routes.set(run.route.id, {
				routeId: run.route.id,
				routePath: run.route.path,
				theme: run.theme,
				viewport: run.viewport.name,
				detail,
			});
		}
	};

	for (const run of runs) {
		if (run.error || !run.keyboard) continue;
		for (const finding of run.axe.violations) addAxe(run, "violation", finding);
		for (const finding of run.axe.incomplete) addAxe(run, "incomplete", finding);
		const keyboard = run.keyboard;
		const flagged = (flag: string) => keyboard.stops.filter((stop) => stop.flags.includes(flag));
		const roleStops = flagged("no-role");
		if (roleStops.length > 0) {
			const stop = roleStops[0];
			addKeyboard(
				run,
				"no-role",
				"No role",
				"Focus lands on an element without a role",
				"serious",
				`${stop.selector} (${stop.tag})`,
				roleStops.length,
			);
		}
		const nameStops = flagged("no-accessible-name");
		if (nameStops.length > 0) {
			const stop = nameStops[0];
			addKeyboard(
				run,
				"no-accessible-name",
				"No accessible name",
				"Focus lands on an element without an accessible name",
				"serious",
				`${stop.selector} (${stop.tag})`,
				nameStops.length,
			);
		}
		const indicatorStops = flagged("focus-not-visible");
		if (indicatorStops.length > 0) {
			const stop = indicatorStops[0];
			addKeyboard(
				run,
				"focus-not-visible",
				"No visible focus indicator",
				"Focused element draws no visible outline, shadow or border change",
				"serious",
				`${stop.selector} (${stop.tag})`,
				indicatorStops.length,
			);
		}
		const outsideStops = flagged("outside-viewport");
		if (outsideStops.length > 0) {
			const stop = outsideStops[0];
			addKeyboard(
				run,
				"outside-viewport",
				"Focus outside the viewport",
				"Focused element has no visible box inside the viewport and the page did not scroll to it",
				"serious",
				`${stop.selector} (${stop.tag}, rect ${Math.round(stop.rect.x)},${Math.round(stop.rect.y)})`,
				outsideStops.length,
			);
		}
		if (keyboard.flags.trapped && keyboard.trap) {
			addKeyboard(
				run,
				"focus-trap",
				"Focus trap",
				"Focus cycles among a few elements before reaching the page's content",
				"serious",
				`cycle of ${keyboard.trap.cycleLength}: ${keyboard.trap.elements.join(" → ")}`,
				1,
			);
		}
		if (keyboard.flags.skipLinkMissing) {
			addKeyboard(
				run,
				"skip-link-missing",
				"No skip link",
				"No skip link exists for bypassing navigation",
				"moderate",
				`first stop: ${keyboard.stops[0]?.selector ?? "(none)"}`,
				1,
			);
		} else if (keyboard.flags.skipLinkNotFirst) {
			addKeyboard(
				run,
				"skip-link-not-first",
				"Skip link is not the first stop",
				"A skip link exists but is not the first Tab stop",
				"moderate",
				`first stop: ${keyboard.stops[0]?.selector ?? "(none)"}; skip link: ${keyboard.skipLink.href}`,
				1,
			);
		}
	}
	return [...groups.values()].sort(
		(a, b) => b.routes.size - a.routes.size || a.key.localeCompare(b.key),
	);
}

interface Headlines {
	axeViolationNodesByImpact: Record<string, number>;
	axeViolationsTotal: number;
	axeViolationRuleRuns: number;
	axeIncompleteNodes: number;
	axeIncompleteRuleRuns: number;
	keyboard: {
		totalStops: number;
		stops: Record<string, number>;
		trappedRoutes: number;
		skipLinkMissingRoutes: number;
		skipLinkNotFirstRoutes: number;
	};
}

function computeHeadlines(runs: RunResult[]): Headlines {
	const impact: Record<string, number> = {
		critical: 0,
		serious: 0,
		moderate: 0,
		minor: 0,
		unknown: 0,
	};
	let violationsTotal = 0;
	let violationRuleRuns = 0;
	let incompleteNodes = 0;
	let incompleteRuleRuns = 0;
	const stops: Record<string, number> = {
		"no-role": 0,
		"no-accessible-name": 0,
		"focus-not-visible": 0,
		"outside-viewport": 0,
	};
	let totalStops = 0;
	const trappedRouteIds = new Set<string>();
	const skipMissingRouteIds = new Set<string>();
	const skipNotFirstRouteIds = new Set<string>();
	for (const run of runs) {
		if (run.error) continue;
		for (const finding of run.axe.violations) {
			violationRuleRuns += 1;
			violationsTotal += finding.nodes;
			impact[finding.impact] = (impact[finding.impact] ?? 0) + finding.nodes;
		}
		for (const finding of run.axe.incomplete) {
			incompleteRuleRuns += 1;
			incompleteNodes += finding.nodes;
		}
		if (!run.keyboard) continue;
		for (const stop of run.keyboard.stops) {
			totalStops += 1;
			for (const flag of stop.flags) {
				if (flag in stops) stops[flag] += 1;
			}
		}
		if (run.keyboard.flags.trapped) trappedRouteIds.add(run.route.id);
		if (run.keyboard.flags.skipLinkMissing) skipMissingRouteIds.add(run.route.id);
		if (run.keyboard.flags.skipLinkNotFirst) skipNotFirstRouteIds.add(run.route.id);
	}
	return {
		axeViolationNodesByImpact: impact,
		axeViolationsTotal: violationsTotal,
		axeViolationRuleRuns: violationRuleRuns,
		axeIncompleteNodes: incompleteNodes,
		axeIncompleteRuleRuns: incompleteRuleRuns,
		keyboard: {
			totalStops,
			stops,
			trappedRoutes: trappedRouteIds.size,
			skipLinkMissingRoutes: skipMissingRouteIds.size,
			skipLinkNotFirstRoutes: skipNotFirstRouteIds.size,
		},
	};
}

function renderGroupTable(groups: FindingGroup[], routeCount: number): string[] {
	const lines: string[] = [];
	const header =
		"| Finding | Impact | Routes | Occurrences | Affected routes | Example |\n" +
		"| --- | --- | --- | --- | --- | --- |";
	lines.push(header);
	const ordered = [...groups].sort(
		(a, b) => b.routes.size - a.routes.size || a.name.localeCompare(b.name),
	);
	for (const group of ordered) {
		const routeList = [...group.routes.keys()].sort().join(", ");
		const example = [...group.routes.values()][0];
		const exampleText = example
			? `${example.routeId} @ ${example.theme}/${example.viewport} — ${truncate(example.detail, 110)}`
			: "";
		const occurrenceLabel =
			group.kind === "keyboard"
				? `${group.occurrences} occurrence(s) (${group.ruleRuns} runs)`
				: `${group.occurrences} nodes (${group.ruleRuns} runs)`;
		lines.push(
			`| ${markdownCell(group.name)} — ${markdownCell(group.help)} | ${group.impact} | ${group.routes.size}/${routeCount} | ${occurrenceLabel} | ${markdownCell(routeList)} | ${markdownCell(exampleText)} |`,
		);
	}
	if (groups.length === 0) {
		lines.push("| _None_ | — | 0 | 0 | — | — |");
	}
	return lines;
}

function renderSummary(runs: RunResult[], routes: RouteSpec[], headlines: Headlines): string {
	const groups = buildGroups(runs);
	const violationGroups = groups.filter((group) => group.kind === "violation");
	const incompleteGroups = groups.filter((group) => group.kind === "incomplete");
	const keyboardGroups = groups.filter((group) => group.kind === "keyboard");
	const failed = runs.filter((run) => run.error);
	const lines: string[] = [];

	lines.push("# Accessibility Audit Summary");
	lines.push("");
	lines.push(
		`Generated ${new Date().toISOString()} against ${BASE}. ` +
			`${routes.length} routes × ${THEMES.length} themes × ${VIEWPORTS.length} viewports = ${runs.length} runs` +
			(failed.length > 0 ? `; ${failed.length} run(s) could not be audited.` : "."),
	);
	lines.push("");
	lines.push("## Routes");
	lines.push("");
	lines.push("| Id | Role | Path | Label |");
	lines.push("| --- | --- | --- | --- |");
	for (const route of routes) {
		lines.push(`| ${route.id} | ${route.role} | \`${route.path}\` | ${route.label} |`);
	}
	lines.push("");
	lines.push("## Headlines");
	lines.push("");
	lines.push(
		`- Axe violations: ${headlines.axeViolationsTotal} node occurrences in ${headlines.axeViolationRuleRuns} rule-runs — critical ${headlines.axeViolationNodesByImpact.critical ?? 0}, serious ${headlines.axeViolationNodesByImpact.serious ?? 0}, moderate ${headlines.axeViolationNodesByImpact.moderate ?? 0}, minor ${headlines.axeViolationNodesByImpact.minor ?? 0}, unknown ${headlines.axeViolationNodesByImpact.unknown ?? 0}.`,
	);
	lines.push(
		`- Axe incomplete: ${headlines.axeIncompleteNodes} node occurrences in ${headlines.axeIncompleteRuleRuns} rule-runs.`,
	);
	lines.push(
		`- Keyboard walk: ${headlines.keyboard.totalStops} stops recorded; no-role ${headlines.keyboard.stops["no-role"]}, no-accessible-name ${headlines.keyboard.stops["no-accessible-name"]}, focus-not-visible ${headlines.keyboard.stops["focus-not-visible"]}, outside-viewport ${headlines.keyboard.stops["outside-viewport"]}; trapped routes ${headlines.keyboard.trappedRoutes}, skip-link missing routes ${headlines.keyboard.skipLinkMissingRoutes}, skip-link not-first routes ${headlines.keyboard.skipLinkNotFirstRoutes}.`,
	);
	if (failed.length > 0) {
		lines.push("");
		lines.push("## Runs That Could Not Be Audited");
		lines.push("");
		for (const run of failed) {
			lines.push(
				`- ${run.route.id} (${run.route.path}) @ ${run.theme}/${run.viewport.name}: ${run.error}`,
			);
		}
	}
	lines.push("");
	lines.push("## Axe Violations");
	lines.push("");
	lines.push(...renderGroupTable(violationGroups, routes.length));
	lines.push("");
	lines.push("## Axe Incomplete");
	lines.push("");
	lines.push(...renderGroupTable(incompleteGroups, routes.length));
	lines.push("");
	lines.push("## Keyboard Walk Checks");
	lines.push("");
	lines.push(...renderGroupTable(keyboardGroups, routes.length));
	lines.push("");
	return lines.join("\n");
}

async function main(): Promise<number> {
	if (!process.env.ANTHERS_SESSION) {
		fail(
			"Run the accessibility audit inside a disposable browser session: `make accessibility-audit`, " +
				"or `cd apps/web && bun run ../../scripts/session.ts browser -- bun run scripts/accessibility-audit.ts`.",
		);
	}
	console.log(`[a11y] session ${process.env.ANTHERS_SESSION} — preview ${BASE}, API ${API_URL}`);

	await runCommand(["bun", "run", "build.ts"], WEB_ROOT, "building the web app");
	await mkdir(OUT_DIR, { recursive: true });

	const envFile = resolve(REPO_ROOT, ".env");
	const apiArgs = [
		"bun",
		...(existsSync(envFile) ? [`--env-file=${envFile}`] : []),
		`--preload=${resolve(REPO_ROOT, "scripts/stripe-secrets-off.ts")}`,
		"src/server.ts",
	];
	const api = Bun.spawn(apiArgs, {
		cwd: API_ROOT,
		env: {
			...process.env,
			PORT: String(API_PORT),
			PREVIEW_PORT: String(PORT),
			ATPROTO_PUBLISH_ENABLED: "true",
		},
		stdout: "ignore",
		stderr: "inherit",
	});
	const preview = Bun.spawn(["bun", "run", "serve.ts"], {
		cwd: WEB_ROOT,
		env: { ...process.env, PORT: String(PORT), API_PORT: String(API_PORT) },
		stdout: "ignore",
		stderr: "inherit",
	});

	let browser: Browser | null = null;
	try {
		console.log("[a11y] waiting for the API and preview server…");
		await waitForServer(`${API_URL}/health`, 180_000);
		await waitForServer(`${BASE}/_health`, 60_000);

		const fixtures = await seedFixtures();
		const work = mediaFixtureWork("video");
		const workPath = `/works/${work.slug}-${work.publicId}`;
		const routes = auditRoutes(fixtures.mediaHandle, workPath);

		browser = await chromium.launch({ args: ["--no-sandbox"] });
		const tokens: Record<Role, string | null> = {
			public: null,
			walker: fixtures.walkerToken,
			creator: fixtures.creatorToken,
		};
		const contexts = new Map<string, BrowserContext>();
		for (const role of ["public", "walker", "creator"] as const) {
			for (const theme of THEMES) {
				contexts.set(`${role}:${theme}`, await createContext(browser, tokens[role], theme));
			}
		}

		interface Task {
			route: RouteSpec;
			theme: Theme;
			viewport: Viewport;
		}
		const tasks: Task[] = [];
		for (const route of routes) {
			for (const theme of THEMES) {
				for (const viewport of VIEWPORTS) tasks.push({ route, theme, viewport });
			}
		}

		const runs: RunResult[] = [];
		let nextTask = 0;
		const worker = async () => {
			for (;;) {
				const index = nextTask;
				nextTask += 1;
				if (index >= tasks.length) return;
				const task = tasks[index];
				const context = contexts.get(`${task.route.role}:${task.theme}`);
				if (!context) fail(`missing browser context for ${task.route.role}:${task.theme}`);
				let run: RunResult;
				try {
					run = await auditRun(context, task.route, task.theme, task.viewport);
					const violationCount = run.axe.violations.reduce((sum, item) => sum + item.nodes, 0);
					const incompleteCount = run.axe.incomplete.reduce((sum, item) => sum + item.nodes, 0);
					const stopFlags = run.keyboard?.stops.reduce((sum, stop) => sum + stop.flags.length, 0);
					console.log(
						`[a11y] ${run.route.id} ${task.theme}/${task.viewport.name}: ` +
							`${violationCount} violation node(s), ${incompleteCount} incomplete node(s), ` +
							`${stopFlags ?? 0} keyboard flag(s)`,
					);
				} catch (err) {
					const message = err instanceof Error ? err.message : String(err);
					run = {
						route: task.route,
						theme: task.theme,
						viewport: task.viewport,
						finalUrl: "",
						title: "",
						axe: emptyAxe(),
						keyboard: null,
						error: message,
					};
					console.error(
						`[a11y] FAILED ${task.route.id} ${task.theme}/${task.viewport.name}: ${message}`,
					);
				}
				runs.push(run);
			}
		};
		const workers = Array.from({ length: Math.max(1, Math.min(CONCURRENCY, tasks.length)) }, () =>
			worker(),
		);
		await Promise.all(workers);
		runs.sort((a, b) => {
			const routeOrder =
				routes.findIndex((route) => route.id === a.route.id) -
				routes.findIndex((route) => route.id === b.route.id);
			if (routeOrder !== 0) return routeOrder;
			if (a.theme !== b.theme) return a.theme.localeCompare(b.theme);
			return a.viewport.name.localeCompare(b.viewport.name);
		});

		const headlines = computeHeadlines(runs);
		const results = {
			generatedAt: new Date().toISOString(),
			baseUrl: BASE,
			apiUrl: API_URL,
			themes: THEMES,
			viewports: VIEWPORTS,
			concurrency: CONCURRENCY,
			cartSeeded: fixtures.cartSeeded,
			mediaHandle: fixtures.mediaHandle,
			routes,
			runs,
			headlines,
		};
		await writeFile(resolve(OUT_DIR, "results.json"), `${JSON.stringify(results, null, "\t")}\n`);
		const summary = renderSummary(runs, routes, headlines);
		await writeFile(resolve(OUT_DIR, "summary.md"), summary);

		const failed = runs.filter((run) => run.error);
		console.log("");
		console.log(
			`[a11y] ${routes.length} routes × ${THEMES.length} themes × ${VIEWPORTS.length} viewports = ${runs.length} runs` +
				(failed.length > 0 ? ` (${failed.length} failed)` : ""),
		);
		console.log(
			`[a11y] axe violations: ${headlines.axeViolationsTotal} node occurrences in ${headlines.axeViolationRuleRuns} rule-runs — ` +
				`critical ${headlines.axeViolationNodesByImpact.critical ?? 0}, ` +
				`serious ${headlines.axeViolationNodesByImpact.serious ?? 0}, ` +
				`moderate ${headlines.axeViolationNodesByImpact.moderate ?? 0}, ` +
				`minor ${headlines.axeViolationNodesByImpact.minor ?? 0}, ` +
				`unknown ${headlines.axeViolationNodesByImpact.unknown ?? 0}`,
		);
		console.log(
			`[a11y] axe incomplete: ${headlines.axeIncompleteNodes} node occurrences in ${headlines.axeIncompleteRuleRuns} rule-runs`,
		);
		console.log(
			`[a11y] keyboard: ${headlines.keyboard.totalStops} stops; ` +
				`no-role ${headlines.keyboard.stops["no-role"]}, ` +
				`no-accessible-name ${headlines.keyboard.stops["no-accessible-name"]}, ` +
				`focus-not-visible ${headlines.keyboard.stops["focus-not-visible"]}, ` +
				`outside-viewport ${headlines.keyboard.stops["outside-viewport"]}; ` +
				`trapped routes ${headlines.keyboard.trappedRoutes}, ` +
				`skip-link missing routes ${headlines.keyboard.skipLinkMissingRoutes}, ` +
				`skip-link not-first routes ${headlines.keyboard.skipLinkNotFirstRoutes}`,
		);
		console.log(
			`[a11y] wrote ${resolve(OUT_DIR, "results.json")} and ${resolve(OUT_DIR, "summary.md")}`,
		);
		return failed.length > 0 ? 1 : 0;
	} finally {
		await browser?.close().catch(() => {});
		preview.kill();
		api.kill();
	}
}

main().then(
	(code) => process.exit(code),
	(err) => {
		console.error(`[a11y] ${err instanceof Error ? err.message : String(err)}`);
		process.exit(1);
	},
);
