// SPDX-License-Identifier: Apache-2.0
/**
 * Moving a Project's images into the Project's own storage namespace.
 *
 * Every other Project image is minted under `projects/{projectId}/` by the upload door. The
 * one exception is the create form, which uploads its thumbnail before the Project row
 * exists and so has nowhere to name — its two objects land under `creators/{userId}/`.
 * This adopts them at creation: copy each object to its Project-scoped key, rewrite the row
 * to that image's **address** rather than its bare key, and only then delete the uploader's
 * copy, so a storage hiccup loses neither the image nor the Project.
 *
 * 🚨 **The row holds the URL `storage.getUrl` builds, not the key.** The Project page, the
 * Library card and the Music Player lens render `projects.thumbnail` directly as an `<img
 * src>`; a bare key is a relative path the browser resolves against the Project's own page,
 * which renders as a broken image.
 *
 * ⚠️ **The row rewrite and the copy are not one transaction**, and the order is deliberate.
 * A failure after the copy but before the rewrite leaves both objects and the old reference,
 * which every read still accepts until the migration finishes. The reverse order would leave
 * a row naming an object that was never written.
 */
import { db, projects } from "@anthers/db";
import { eq } from "drizzle-orm";
import { storage } from "./storage/index.js";
import { projectKeyForMigration, urlToKey } from "./storage/keys.js";

type ProjectRow = typeof projects.$inferSelect;

/** The ACL a Project image's key implies: framing sources are owner-only, the rest public. */
function aclForKey(key: string): "public" | "private" {
	return key.includes("/sources/") ? "private" : "public";
}

/**
 * Adopt a newly created Project's pre-creation uploads into its own namespace.
 *
 * Returns the row as it now stands. A Project whose images are already Project-scoped (or
 * which has none) is returned untouched.
 */
export async function adoptProjectImagesAtCreation(project: ProjectRow): Promise<ProjectRow> {
	const updates: Partial<Pick<ProjectRow, "thumbnail" | "thumbnailSource">> = {};
	const copied: string[] = [];

	for (const field of ["thumbnail", "thumbnailSource"] as const) {
		const ref = project[field];
		if (!ref) continue;
		const key = urlToKey(ref);
		const next = projectKeyForMigration(key, project.id);
		if (!next || next === key) continue;
		try {
			const bytes = await storage.read(key);
			if (!bytes) continue;
			await storage.upload(next, Buffer.from(bytes), "image/webp", aclForKey(next));
			updates[field] = await storage.getUrl(next);
			copied.push(key);
		} catch (error) {
			console.error(`[project-images] could not adopt ${key} for Project ${project.id}:`, error);
		}
	}

	if (Object.keys(updates).length === 0) return project;

	const [updated] = await db
		.update(projects)
		.set(updates)
		.where(eq(projects.id, project.id))
		.returning();
	const row = updated ?? { ...project, ...updates };

	// The row now names the new keys, so the pre-creation copies are unreachable. A failure
	// here strands an object under the uploader's prefix, which their account sweep reaches;
	// it never breaks the Project.
	for (const key of copied) {
		await storage.delete(key).catch((error) => {
			console.error(`[project-images] could not remove the adopted copy ${key}:`, error);
		});
	}

	return row;
}
