// SPDX-License-Identifier: Apache-2.0
/**
 * Mapping a Work onto its public `org.anthers.work` record.
 *
 * ⭐ The load-bearing assertion is that the produced record passes the Lexicon's OWN
 * validator — the one generated from `lexicons/org/anthers/work.json`. Asserting field by
 * field against a hand-written expectation would only restate the mapper's formula; running
 * the schema is the one check that can tell us the Lexicon is adequate for our data, which
 * has to be true before it is published as a public commitment.
 */
import { describe, expect, it } from "bun:test";
import { workRecord } from "@anthers/shared/lexicons";
import {
	type PublishableWork,
	unpublishableReason,
	workToRecord,
	workUrl,
} from "../services/atproto-records.js";

const BASE = "https://anthers.org";
const RELEASED = new Date("2026-07-01T00:00:00.000Z");

/** A released Work that anyone may open: one baseline row, allowed, priced at zero. */
function openWork(overrides: Partial<PublishableWork> = {}): PublishableWork {
	return {
		id: 1,
		creatorId: 42,
		streamEnabled: true,
		downloadEnabled: false,
		maturity: "general",
		takedownStatus: "active",
		quarantineStatus: "none",
		notPublishedAt: null,
		visibility: "released",
		access: [{ threshold: 0, allow: true, price: "0" }] as never,
		type: "video",
		title: "A Short Film",
		description: "Ten minutes of something.",
		slug: "a-short-film",
		publicId: 90210,
		releasedAt: RELEASED,
		originallyReleased: null,
		...overrides,
	};
}

describe("a listing that names nothing", () => {
	// 🚨 `works.title` defaults to the empty string and the update route treats it as optional,
	// so a Work really can be released without a name — and `title ?? ""` in the mapper would
	// then satisfy the Lexicon's `required` structurally while publishing an anonymous entry in
	// somebody's public Catalog. Found while writing the field's own description, which is a
	// decent argument for writing them.
	it("refuses a Work with no title", () => {
		expect(unpublishableReason(openWork({ title: "" }))).toBe("missing_title");
	});

	it("refuses a Work whose title is only whitespace", () => {
		expect(unpublishableReason(openWork({ title: "   " }))).toBe("missing_title");
	});

	it("refuses a Work whose title is null", () => {
		expect(unpublishableReason(openWork({ title: null }))).toBe("missing_title");
	});
});

describe("the Adult rung never reaches the network", () => {
	// 🚨 Anthers answers 404 for an Adult Work to anybody who has not opted in and verified —
	// its EXISTENCE is withheld, not merely its bytes. A record carries the title, the
	// description and the URL onto a network with no verification of any kind and no way to
	// un-publish, so it would hand strangers exactly what the rung withholds.
	it("refuses an Adult Work", () => {
		expect(unpublishableReason(openWork({ maturity: "adult" }))).toBe("adult_rung");
	});

	// ⚠️ The direction this must fail in. `requiresAdultVerification` answers true for anything
	// it does not recognize, so a rung added later is withheld until somebody decides
	// otherwise rather than published until somebody notices.
	it("refuses a rating this build has never heard of", () => {
		expect(unpublishableReason(openWork({ maturity: "explicit-something" }))).toBe("adult_rung");
	});

	it("refuses a Work with no rating at all", () => {
		expect(unpublishableReason(openWork({ maturity: null as never }))).toBe("adult_rung");
	});

	// ⭐ Mature is deliberately NOT excluded. It is a warning and a filter input carrying no
	// access consequence — such a Work stays reachable signed-out, so its title and description
	// are already public and withholding the record would withhold nothing.
	it("publishes a Mature Work, which carries no access consequence", () => {
		expect(unpublishableReason(openWork({ maturity: "mature" }))).toBeNull();
	});
});

describe("what may be published at all", () => {
	it("publishes a released, active Work", () => {
		expect(unpublishableReason(openWork())).toBeNull();
		expect(workToRecord(openWork(), { baseUrl: BASE })).not.toBeNull();
	});

	// 🚨 Each of these is a promise a public record would break, not a tidiness rule.
	it.each([
		["private", { visibility: "private" }, "not_released"],
		["withdrawn", { visibility: "withdrawn" }, "not_released"],
		["taken down", { takedownStatus: "taken_down" }, "taken_down"],
	])("refuses to publish a %s Work", (_label, overrides, reason) => {
		const work = openWork(overrides as Partial<PublishableWork>);
		expect(unpublishableReason(work)).toBe(reason as never);
		expect(workToRecord(work, { baseUrl: BASE })).toBeNull();
	});

	it("publishes a pre-release page with a status and no release date", () => {
		const at = new Date(Date.now() - 60_000);
		const planned = new Date(Date.now() + 24 * 60 * 60_000);
		const work = openWork({
			visibility: "private",
			releasedAt: null,
			preReleaseAt: at,
			scheduledReleaseAt: planned,
		});
		expect(unpublishableReason(work)).toBeNull();
		const record = workToRecord(work, { baseUrl: BASE })!;
		expect(record.status).toBe("pre_release");
		expect(record.preReleaseAt).toBe(at.toISOString());
		expect(record.plannedReleaseAt).toBe(planned.toISOString());
		expect(record.releasedAt).toBeUndefined();
		expect(workRecord.safeParse(record).success).toBe(true);
	});

	it("does not publish a pre-release page before its date arrives", () => {
		const work = openWork({
			visibility: "private",
			releasedAt: null,
			preReleaseAt: new Date(Date.now() + 60_000),
			scheduledReleaseAt: null,
		});
		expect(unpublishableReason(work)).toBe("not_released");
	});

	it("publishes a released Work with an explicit status", () => {
		const record = workToRecord(openWork(), { baseUrl: BASE })!;
		expect(record.status).toBe("released");
		expect(record.releasedAt).toBe(RELEASED.toISOString());
		expect(record.preReleaseAt).toBeUndefined();
		expect(workRecord.safeParse(record).success).toBe(true);
	});

	it("fails closed on a visibility value it does not recognize", () => {
		// A record, once public, cannot be recalled by deleting it — the firehose already
		// carried it — so an unknown state must not default to publishable.
		expect(unpublishableReason(openWork({ visibility: "some_future_state" }))).toBe("not_released");
	});
});

describe("the record validates against its own Lexicon", () => {
	it("accepts a fully populated record", () => {
		const record = workToRecord(openWork(), { baseUrl: BASE });
		expect(workRecord.safeParse(record).success).toBe(true);
	});

	it("accepts a record with every optional field absent", () => {
		const record = workToRecord(openWork({ description: "" }), { baseUrl: BASE });
		expect(record).not.toHaveProperty("description");
		expect(workRecord.safeParse(record).success).toBe(true);
	});
});

describe("the release date", () => {
	it("reports the Work's own release date", () => {
		expect(workToRecord(openWork(), { baseUrl: BASE })?.releasedAt).toBe(
			"2026-07-01T00:00:00.000Z",
		);
	});

	it("refuses to publish a released Work with no release date", () => {
		// 🚨 No current path produces this: the update route stamps `releasedAt` on first
		// release and the seed script sets it too. The only rows carrying it in the dev
		// database come from test fixtures inserting `visibility: "released"` directly.
		// So reporting it beats approximating it — if it ever appears in production it is a
		// bug worth seeing, and the alternative was writing a date we know is wrong into a
		// record other people cache.
		const work = openWork({ releasedAt: null });
		expect(unpublishableReason(work)).toBe("missing_release_date");
		expect(workToRecord(work, { baseUrl: BASE })).toBeNull();
	});
});

describe("the original release date", () => {
	it("carries the date a work first came out elsewhere", () => {
		const record = workToRecord(
			openWork({ originallyReleased: new Date("2021-05-01T00:00:00.000Z") }),
			{ baseUrl: BASE },
		);
		expect(record?.originallyReleased).toBe("2021-05-01T00:00:00.000Z");
		expect(workRecord.safeParse(record).success).toBe(true);
	});

	it("omits the field when the work first came out here", () => {
		// Absence, not a null: `releasedAt` already answers when it came out, and the field is
		// not nullable, so there is no way to write "asserted none" even if a creator wanted to.
		const record = workToRecord(openWork(), { baseUrl: BASE });
		expect(record).not.toHaveProperty("originallyReleased");
		expect(workRecord.safeParse(record).success).toBe(true);
	});
});

describe("access is what a stranger would find", () => {
	it("marks a freely-openable Work open", () => {
		expect(workToRecord(openWork(), { baseUrl: BASE })?.access).toEqual({ state: "open" });
	});

	it("marks a Work behind a creator's Badge gated", () => {
		const work = openWork({
			access: [
				{ threshold: 0, allow: false, price: "0" },
				{ threshold: 9, allow: true, price: "0" },
			] as never,
		});
		expect(workToRecord(work, { baseUrl: BASE })?.access).toEqual({ state: "gated" });
	});

	it("marks a purchasable Work gated", () => {
		const work = openWork({
			access: [{ threshold: 0, allow: true, price: "12.00" }] as never,
		});
		expect(workToRecord(work, { baseUrl: BASE })?.access).toEqual({ state: "gated" });
	});

	it("is an object rather than a bare string, so context can be added later", () => {
		// 🚨 `knownValues` is open, so new *values* are free — but "types can not change",
		// so a string could never become an object. Under atproto Spaces a listing may need
		// to name the space that grants access, and only an object can grow that way.
		const shape = (workRecord.schema as { shape?: Record<string, unknown> }).shape;
		expect(shape).toBeDefined();
		const record = workToRecord(openWork(), { baseUrl: BASE });
		expect(typeof record?.access).toBe("object");
	});
});

describe("what the record must never carry", () => {
	it("has no field capable of holding the deliverable", () => {
		// The Lexicon's shape is the guarantee, so this asserts the schema rather than the
		// mapper: a repo is world-readable, and a `body` field would be a gate bypass no
		// amount of care in the mapper could close.
		const props = Object.keys(
			(workRecord.schema as { shape?: Record<string, unknown> }).shape ?? {},
		);
		// ⚠️ Without this the test is a tautology: if `shape` ever moves, `props` is empty
		// and every assertion below passes by describing nothing.
		expect(props.length).toBeGreaterThan(3);
		expect(props).toContain("title");
		for (const forbidden of ["body", "bodyHtml", "lyrics", "sourceKey", "embedUrl"]) {
			expect(props).not.toContain(forbidden);
		}
	});

	it("carries no field that assumes what kind of thing a Work is", () => {
		// ⭐ The principle that keeps `durationSeconds` off the record: a listing must not
		// encode assumptions about a Work's shape. Duration assumed time-based media, which
		// excludes actively developed software, patched games and serial comics — mediums
		// Anthers welcomes. An original-release date describes when a work came out, not what
		// kind of thing it is, which is why it is not in this set.
		const props = Object.keys(
			(workRecord.schema as { shape?: Record<string, unknown> }).shape ?? {},
		);
		expect(props.length).toBeGreaterThan(3);
		for (const shaped of ["durationSeconds", "readMinutes", "pageCount", "extent", "fileSize"]) {
			expect(props).not.toContain(shaped);
		}
	});

	it("names every medium the platform actually has a consumption mode for", async () => {
		// 🚨 The first draft of this list came from a stale comment in `content.ts` and was
		// missing `ebook` — a real medium with its own user, added the week before. The
		// authority is `CONSUMPTION` in `attention.ts`, because a type absent from there
		// earns its creator nothing; a type absent from here merely reads oddly.
		//
		// ⚠️ Asserted against the Lexicon JSON rather than the generated validator, because
		// `knownValues` is an OPEN set and so is not a validation constraint — the generated
		// schema drops it, which is exactly why adding a medium later is not a breaking
		// change. The JSON is the artifact that gets published, so the JSON is what to check.
		// ⚠️ Resolved from this file rather than from the cwd. Both paths are repo-root
		// relative, so they read fine under `bun test` from the root and threw ENOENT under
		// `bun run --filter '*' test`, where the cwd is `apps/api` — which is what CI and
		// `make verify` run. The test was therefore red on `main` and green whenever anyone
		// checked it in isolation, which is the worst of the two ways for a test to be broken.
		const repoRoot = new URL("../../../../", import.meta.url).pathname;
		const lexicon = await Bun.file(`${repoRoot}lexicons/org/anthers/work.json`).json();
		const known: string[] = lexicon.defs.main.record.properties.kind.knownValues;
		const attention = await Bun.file(`${repoRoot}packages/shared/src/attention.ts`).text();
		const consumption = attention.slice(
			attention.indexOf("const CONSUMPTION"),
			attention.indexOf("};", attention.indexOf("const CONSUMPTION")),
		);
		const mediums = [...consumption.matchAll(/^\t(\w+):/gm)].map((m) => m[1]);
		expect(mediums.length).toBeGreaterThan(5);
		for (const medium of mediums) expect(known).toContain(medium);
	});
});

describe("the canonical url", () => {
	it("matches the app's own work route", () => {
		expect(workUrl(openWork(), BASE)).toBe("https://anthers.org/works/a-short-film-90210");
	});

	it("tolerates a base url with a trailing slash", () => {
		expect(workUrl(openWork(), "https://anthers.org/")).toBe(
			"https://anthers.org/works/a-short-film-90210",
		);
	});
});

describe("credits on the public listing", () => {
	it("omits a did credit that has not been accepted", () => {
		const record = workToRecord(
			openWork({
				credits: [{ role: "Written by", contributor: "did:plc:alice", types: ["created"] }],
			}),
			{ baseUrl: BASE },
		);
		expect(record).not.toHaveProperty("credits");
		expect(workRecord.safeParse(record).success).toBe(true);
	});

	it("includes a did credit that has been accepted", () => {
		const confirmed = new Set(["did:plc:alice|Written by"]);
		const record = workToRecord(
			openWork({
				credits: [{ role: "Written by", contributor: "did:plc:alice", types: ["created"] }],
			}),
			{ baseUrl: BASE, confirmedCredits: confirmed },
		);
		expect(record?.credits).toEqual([
			{
				role: "Written by",
				contributor: { $type: "org.anthers.work#didContributor", did: "did:plc:alice" },
				types: ["created"],
			},
		]);
		expect(workRecord.safeParse(record).success).toBe(true);
	});

	it("always includes a name credit regardless of acceptance", () => {
		const record = workToRecord(
			openWork({
				credits: [{ role: "Art by", contributor: "Jordan Doe", types: ["created"] }],
			}),
			{ baseUrl: BASE },
		);
		expect(record?.credits).toEqual([
			{
				role: "Art by",
				contributor: { $type: "org.anthers.work#namedContributor", name: "Jordan Doe" },
				types: ["created"],
			},
		]);
		expect(workRecord.safeParse(record).success).toBe(true);
	});

	it("omits the credits field entirely when no credit is publicly visible", () => {
		const record = workToRecord(
			openWork({
				credits: [{ role: "Written by", contributor: "did:plc:alice", types: ["created"] }],
			}),
			{ baseUrl: BASE },
		);
		expect(record).not.toHaveProperty("credits");
	});

	it("mixes accepted did credits and name credits", () => {
		const confirmed = new Set(["did:plc:alice|Written by"]);
		const record = workToRecord(
			openWork({
				credits: [
					{ role: "Written by", contributor: "did:plc:alice", types: ["created"] },
					{ role: "Art by", contributor: "Jordan Doe", types: ["created"] },
					{ role: "Music by", contributor: "did:plc:bob", types: ["created"] },
				],
			}),
			{ baseUrl: BASE, confirmedCredits: confirmed },
		);
		expect(record?.credits).toEqual([
			{
				role: "Written by",
				contributor: { $type: "org.anthers.work#didContributor", did: "did:plc:alice" },
				types: ["created"],
			},
			{
				role: "Art by",
				contributor: { $type: "org.anthers.work#namedContributor", name: "Jordan Doe" },
				types: ["created"],
			},
		]);
		expect(workRecord.safeParse(record).success).toBe(true);
	});

	it("publishes an anonymous generated credit with no contributor field", () => {
		// A `generated` row may name nobody (the settled rule — a machine makes nothing anyone
		// owns), and an anonymous credit carries no contributor object at all rather than an
		// empty name — absence, not an empty value.
		const record = workToRecord(
			openWork({
				credits: [{ role: "Cover art generated", contributor: "", types: ["generated"] }],
			}),
			{ baseUrl: BASE, confirmedCredits: new Set() },
		);
		expect(record?.credits).toEqual([{ role: "Cover art generated", types: ["generated"] }]);
		expect(record?.credits?.[0]).not.toHaveProperty("contributor");
		expect(workRecord.safeParse(record).success).toBe(true);
	});

	it("omits a blank role and keeps a bare generated assertion publishable", () => {
		// A bare `generated` row carries only the type signal — no role, no contributor — and is valid.
		const record = workToRecord(
			openWork({
				credits: [{ role: "   ", contributor: "", types: ["generated"] }],
			}),
			{ baseUrl: BASE, confirmedCredits: new Set() },
		);
		expect(record?.credits).toEqual([{ types: ["generated"] }]);
		expect(workRecord.safeParse(record).success).toBe(true);
	});
});

describe("a gated listing's space pointers", () => {
	const SPACE = "at://did:plc:casey/space/org.anthers.creatorSpace/90210";
	const MANIFEST = `${SPACE}/did:plc:casey/org.anthers.gatedManifest/manifest`;

	const gatedWork = () =>
		openWork({ access: [{ threshold: 0, allow: true, price: "5.00" }] as never });

	it("carries the space and the manifest when both were written", () => {
		const record = workToRecord(gatedWork(), {
			baseUrl: BASE,
			accessPointers: { space: SPACE, manifest: MANIFEST },
		});
		expect(record?.access).toEqual({ state: "gated", space: SPACE, manifest: MANIFEST });
		expect(workRecord.safeParse(record).success).toBe(true);
	});

	it("carries the space without a manifest when the manifest has not landed", () => {
		const record = workToRecord(gatedWork(), {
			baseUrl: BASE,
			accessPointers: { space: SPACE, manifest: null },
		});
		expect(record?.access).toEqual({ state: "gated", space: SPACE });
		expect(workRecord.safeParse(record).success).toBe(true);
	});

	it("never points an open Work at a space", () => {
		// A Work that used to be gated keeps its space on disk; the listing must not point at it
		// once nobody is being asked to pay, or a user would follow a door that no longer means
		// anything.
		const record = workToRecord(openWork(), {
			baseUrl: BASE,
			accessPointers: { space: SPACE, manifest: MANIFEST },
		});
		expect(record?.access).toEqual({ state: "open" });
	});

	it("never advertises a manifest with no space to hold it", () => {
		const record = workToRecord(gatedWork(), {
			baseUrl: BASE,
			accessPointers: { space: null, manifest: MANIFEST },
		});
		expect(record?.access).toEqual({ state: "gated" });
	});
});
