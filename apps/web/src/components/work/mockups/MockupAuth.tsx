// SPDX-License-Identifier: Apache-2.0

import { AuthContext, type AuthContextValue, type User } from "@anthers/web-shared/auth";
import type { ReactNode } from "react";
// @ts-expect-error Bun bundles the portrait for the mock account; assets.d.ts declares only *.png.
import parkerPortrait from "../../../../public/images/parker.jpg";

const MOCK_USER: User = {
	id: 1,
	handle: "parkerhdavis.com",
	email: "parker@example.com",
	displayName: "Parker Davis",
	bio: null,
	creatorMode: false,
	isCreator: false,
	isDiscordAvailable: false,
	isDiscordLinked: false,
	avatar: parkerPortrait,
	bannerImage: null,
	avatarSource: null,
	bannerImageSource: null,
	avatarCrop: null,
	bannerImageCrop: null,
	websiteUrl: null,
	location: null,
	profileLayout: null,
	emailVerified: true,
	themePreference: null,
	homeDefaultTab: "discovery",
	homeRecipe: null,
	savedRecipes: null,
	persistentMiniplayer: false,
	keyboardShortcuts: null,
	readerChecklistDismissedAt: "2026-12-31T00:00:00.000Z",
	creatorChecklistDismissedAt: null,
	atprotoDid: "did:plc:mockup",
	atprotoPdsUrl: "https://pds.example",
	termsAcceptedAt: "2026-12-31T00:00:00.000Z",
	createdAt: "2026-12-31T00:00:00.000Z",
};

const noop = async () => {};
const MOCK_AUTH: AuthContextValue = {
	user: MOCK_USER,
	isLoading: false,
	isAuthenticated: true,
	signOut: noop,
	signInWithIdentity: noop,
	signUpWithBluesky: noop,
	grantPublishing: noop,
	refreshUser: noop,
};

/** Supplies a stable account to the real signed-in layout without touching a session or API. */
export default function MockupAuth({ children }: { children: ReactNode }) {
	return <AuthContext.Provider value={MOCK_AUTH}>{children}</AuthContext.Provider>;
}
