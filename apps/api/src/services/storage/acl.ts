// SPDX-License-Identifier: Apache-2.0
/**
 * Which uploaded media is world-readable — a pure allowlist, so the decision is
 * testable without S3, a bucket, or a network. Same shape as `services/access.ts`
 * and `packages/shared/src/attention.ts`: the policy is a function, and the caller
 * consults it rather than restating it.
 *
 * The rule is stated as an ALLOWLIST on purpose. It used to be a denylist at the
 * upload route — "private if video/audio/asset, else public" — and `mediaType`
 * arrives unvalidated straight off a multipart form, so any unrecognized value fell
 * through to the catch-all key prefix *and* came out public. Inverted, an unknown
 * type is locked, and a media type added to the route's switch later stays locked
 * until someone deliberately lists it here.
 */

// `import type` only, and deliberately: this module has no runtime imports at all, which is
// what lets it be tested without S3, a bucket or a database. A type import is erased.
import type { QuarantineObjectKind } from "../quarantine.js";

/**
 * Display chrome — the imagery a user is meant to see *before* they have access:
 * avatars, headers, covers, thumbnails, gallery shots, inline post images.
 * Nothing here is ever a gated deliverable, which is the entire test for membership.
 */
export const PUBLIC_MEDIA_TYPES: ReadonlySet<string> = new Set([
	"avatar",
	// `banner` is the current word for a profile's 3:1 image; `header` is the retired one,
	// kept accepted so a tab opened across the rename cannot store its upload private.
	"banner",
	"header",
	// A profile's page background image, shown behind the blocks.
	"background",
	// `thumbnail` covers a Work's and a Project's poster; `cover` is the retired Project word.
	"thumbnail",
	"cover",
	// A post body's inline image is display chrome before purchase. A storefront preview
	// image is not: it follows the Work's rating and disappears with the Work, so it stays
	// private and is served through the access-checked preview route.
	"inline-image",
]);

/**
 * The image media types an upload may name, for the MIME and extension allowlist.
 *
 * `image`, `gallery` and `screenshot` are deliberately absent: an image Work's source set
 * is its gallery, and a gallery is the deliverable, not the storefront. They are stored
 * private under `source-images/` and reach a user only through an access-checked route.
 */
export const IMAGE_MEDIA_TYPES: ReadonlySet<string> = new Set([
	"avatar",
	"banner",
	"header",
	"background",
	"cover",
	"thumbnail",
	"inline-image",
	"preview-image",
	"image",
	"gallery",
	"screenshot",
]);

/** The raster types an image upload may carry, and the extensions each may use. */
export const IMAGE_MIME_EXTENSIONS: Readonly<Record<string, readonly string[]>> = {
	"image/png": ["png"],
	"image/jpeg": ["jpg", "jpeg"],
	"image/webp": ["webp"],
	"image/avif": ["avif"],
};

/**
 * Whether an image upload's declared MIME and filename agree with the allowlist.
 *
 * Returns the reason to refuse, or null. The extension is checked rather than trusted
 * because the key's extension is what a browser and a CDN read, and a PNG named `.html`
 * would be served as HTML from a trusted subdomain even though the bytes were an image.
 * SVG is absent on purpose: it is a script-capable document, not a raster image.
 */
export function imageUploadProblem(mimeType: string, filename: string): string | null {
	const allowed = IMAGE_MIME_EXTENSIONS[mimeType];
	if (!allowed)
		return "That file isn't one of the image types this surface accepts. Use PNG, JPEG, WebP or AVIF.";
	const dot = filename.lastIndexOf(".");
	const ext = dot >= 0 ? filename.slice(dot + 1).toLowerCase() : "";
	if (!allowed.includes(ext)) {
		return "That file's extension does not match its image type.";
	}
	return null;
}

/**
 * The stored ACL for an uploaded media type. Fails closed: anything not explicitly
 * listed as display chrome — including `null`, `undefined`, and any string a client
 * invents — is private, and reaches users only through an access-checked endpoint
 * that signs per request.
 */
export function aclForMediaType(mediaType: string | null | undefined): "public" | "private" {
	return PUBLIC_MEDIA_TYPES.has(mediaType ?? "") ? "public" : "private";
}

/**
 * Which quarantine subject a match on this upload would name, or `null` when the object is
 * not perceptually hashable and so is not scanned in the request path at all.
 *
 * ⭐ **This is a third answer to the same question the two functions above answer, from the
 * same unvalidated form field, which is why it lives beside them.** The scanned set is the
 * display-chrome allowlist *plus the catch-all*, and stating them adjacently is what makes
 * the single difference visible: an unrecognized `mediaType` is stored **private** and
 * **is** scanned, because failing closed means something different for each question — for
 * an ACL it means withhold, and for detection it means look.
 *
 * 🚨 **Video, audio and assets are the deliberate omission and are not a gap.** PDQ has
 * nothing to say about audio or a game archive, a video needs decoding into frames rather
 * than hashing whole, and all three arrive here at up to 500 MB. They are scanned by
 * `QUEUES.SCAN_MEDIA` once a key is attached to a Work, which is the path the child-safety coverage map, which is deliberately not public §
 * *The ingest inventory* describes and the only one available for the presigned door.
 *
 * ⚠️ **`thumbnail` returns a `WorkObjectKind` and that is correct.** A thumbnail is minted
 * through this route before the Work row exists, so at scan time it genuinely belongs to no
 * Work — the kind names what the object *is*, and the absence of a Work is what decides
 * which quarantine door it takes.
 */
export function scannedObjectKind(
	mediaType: string | null | undefined,
): QuarantineObjectKind | null {
	switch (mediaType) {
		case "video":
		case "audio":
		case "asset":
		// A trailer is a video and needs decoding rather than whole-file hashing, so it
		// queues `SCAN_MEDIA` when it is attached, exactly as a Work's source does. A
		// trailer's caption is text and rides the Work's caption rule: the WebVTT parse is
		// its ingest gate (`services/captions.ts`), so no perceptual pass here.
		case "preview-video":
		case "preview-caption":
			return null;
		case "avatar":
			return "avatar";
		case "background":
			return "background";
		case "banner":
		// The retired words, mapped to the object they name now: a `header` upload is a
		// banner and a `cover` upload is a thumbnail, so an operator reads the new noun.
		case "header":
			return "banner";
		case "cover":
			return "thumbnail";
		case "thumbnail":
		case "inline-image":
			return mediaType;
		// One key prefix, so one kind. An operator reading `gallery` and an operator reading
		// the key are looking at the same place. A preview screenshot is display chrome on
		// the storefront and takes the same inline scan as a gallery image.
		case "gallery":
		case "image":
		case "screenshot":
		case "preview-image":
			return "gallery";
		default:
			return "upload";
	}
}

/**
 * The key prefixes that hold display chrome, under the creator or Work namespace.
 *
 * This is the same policy as `PUBLIC_MEDIA_TYPES` seen from the other end. The allowlist
 * above answers *"may this upload be world-readable?"* at write time, when the media type
 * is in hand; this answers *"is this object world-readable?"* at read time, when only the
 * key is. Both must say the same thing about the same object, and `storage-buckets.test.ts`
 * asserts they do against the key shapes the media-upload route actually mints.
 *
 * 🚨 **This became load-bearing when storage moved to a provider without per-object ACLs.**
 * On S3 and Spaces, `public-read` versus `private` is carried by the object itself, so the
 * two kinds can share a bucket and a mistake exposes exactly one file. Cloudflare R2 has no
 * per-object ACL: access is granted by attaching a custom domain to a **bucket**, and
 * everything inside it becomes readable by key. So the boundary has to be the bucket, and
 * this function is what decides which one an object belongs to.
 *
 * ⭐ **Objects belong to the thing they are part of, so the prefix test has three roots.**
 * Account chrome lives under `creators/{id}/`, a Work's display images under
 * `works/{workId}/`, and a Project's under `projects/{projectId}/`; the display-chrome
 * prefixes are the same set either way. Everything else fails closed.
 */
export const PUBLIC_KEY_PREFIXES: readonly string[] = [
	"avatars/",
	"banners/",
	"headers/",
	"thumbnails/",
	"covers/",
	"inline-images/",
	"backgrounds/",
];

/** Whether a storage key holds display chrome, and so belongs in the public bucket. */
export function isPublicKey(key: string): boolean {
	// Every key the application mints is `creators/{id}/…`, `works/{id}/…` or
	// `projects/{id}/…`; the media type is the segment (or two) that follows. Anything else
	// is unrecognized and private.
	const match = /^(?:creators|works|projects)\/\d+\/(.+)$/.exec(key);
	if (!match) return false;
	return PUBLIC_KEY_PREFIXES.some((prefix) => match[1].startsWith(prefix));
}

/**
 * Where quarantined material is parked, in the private bucket, with no way back out.
 *
 * 🚨 **This prefix is the second of two independent denials, and it exists because the
 * first one can be forgotten.** `resolveAccessSync` refuses a quarantined Work to
 * everybody including its buyers, which every delivery route inherits — but a route
 * added later that signs a key without resolving a Work would hand the bytes over, and
 * that is the one failure in this codebase with no acceptable version. So the key
 * itself is unservable: {@link assertServableKey} throws in `getUrl` and in the
 * presigner, which is every door bytes leave through.
 *
 * It is deliberately NOT under `creators/{id}/`, so `isPublicKey` returns false for it
 * on the existing fail-closed path rather than on a new rule that could disagree.
 */
export const QUARANTINE_PREFIX = "quarantine/";

/** Whether a storage key names quarantined material. */
export function isQuarantinedKey(key: string): boolean {
	return key.startsWith(QUARANTINE_PREFIX);
}

/**
 * The key a quarantined object is parked at. Reversible on purpose — a quarantine is a
 * state and never a delete, so a cleared finding has to be able to put the object back
 * exactly where the database still says it is.
 */
export function quarantineKeyFor(key: string): string {
	return isQuarantinedKey(key) ? key : `${QUARANTINE_PREFIX}${key}`;
}

/** The key a quarantined object came from. Inverse of {@link quarantineKeyFor}. */
export function originalKeyFor(key: string): string {
	return isQuarantinedKey(key) ? key.slice(QUARANTINE_PREFIX.length) : key;
}

/**
 * Refuse to produce any URL for quarantined material. Called by both storage backends.
 *
 * Throwing rather than returning null is the whole point: a null would be handed to a
 * caller expecting a string and would surface as an odd 404 somewhere downstream, which
 * is indistinguishable from an ordinary missing object. A throw stops the request, and a
 * 500 on a quarantined key is the correct outcome — nothing should be asking.
 */
export function assertServableKey(key: string): void {
	if (isQuarantinedKey(key)) {
		throw new Error(`Refusing to serve quarantined object: ${key}`);
	}
}
