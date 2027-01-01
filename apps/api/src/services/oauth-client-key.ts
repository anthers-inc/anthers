// SPDX-License-Identifier: Apache-2.0
/**
 * Anthers' OAuth client-authentication key.
 *
 * ⭐ **Why this key exists.** ATProto grants a public OAuth client a two-week session ceiling
 * even when its tokens are refreshed, so every Bluesky-hosted account has to sign in again
 * every two weeks. A confidential client authenticates itself to the authorization server with
 * a `private_key_jwt` assertion and is allowed a much longer session lifetime (two years on
 * bsky.social). The assertion is signed with this key, the public half is published in the
 * client metadata's `jwks`, and `OAuthClient` receives the private key as its keyset.
 *
 * 🚨 **Separate from `ATPROTO_CLIENT_JWK` on purpose.** That key signs Space client
 * attestations, and its rotation is independent of OAuth client authentication. Sharing one
 * key would make rotating either invalidate the other, the same reason `ACCESS_SIGNING_JWK`
 * has its own key. Both public halves are published in the same `jwks` document.
 *
 * ⚠️ **A deployment without `ATPROTO_OAUTH_CLIENT_JWK` falls back to a public client.** It
 * keeps working with two-week sessions, while a checkout generates an ephemeral key per
 * process so the metadata and the keyset agree in tests and staging.
 */
import { isDevCheckout } from "@anthers/db/dev-only";
import { JoseKey } from "@atproto/jwk-jose";
import { p256 } from "@noble/curves/nist.js";
import { isPublicDeployment } from "../lib/deployment.js";

export interface OAuthClientPublicJwk {
	kty: "EC";
	crv: "P-256";
	x: string;
	y: string;
	kid: string;
	alg: "ES256";
	use: "sig";
}

export interface OAuthClientAuthKey {
	/** The private key the SDK signs `client_assertion` JWTs with. */
	joseKey: JoseKey;
	/** The public half published in the client metadata's `jwks`. */
	publicJwk: OAuthClientPublicJwk;
}

let cached: OAuthClientAuthKey | null | undefined;

/** This process's OAuth client-authentication key, or null when it has none it can use. */
export function oauthClientAuthKey(): OAuthClientAuthKey | null {
	if (cached !== undefined) return cached;
	const raw = process.env.ATPROTO_OAUTH_CLIENT_JWK?.trim();
	if (raw) {
		try {
			cached = fromPrivateJwk(JSON.parse(raw) as Record<string, unknown>);
			return cached;
		} catch (error) {
			// A malformed key is a misconfiguration; publishing no key and keeping the public
			// fallback is safer than advertising a key the client cannot sign with.
			console.error(
				`[oauth-client-key] ATPROTO_OAUTH_CLIENT_JWK is not a usable P-256 JWK: ` +
					`${error instanceof Error ? error.message : String(error)}`,
			);
			cached = null;
			return null;
		}
	}
	if (isPublicDeployment()) {
		if (!isDevCheckout(import.meta.dir)) {
			console.error(
				"[oauth-client-key] ATPROTO_OAUTH_CLIENT_JWK is not set; OAuth sessions fall back to two-week public clients",
			);
		}
		cached = null;
		return null;
	}
	const secretKey = p256.utils.randomSecretKey();
	const publicKey = p256.getPublicKey(secretKey, false);
	cached = fromPrivateJwk({
		kty: "EC",
		crv: "P-256",
		x: Buffer.from(publicKey.slice(1, 33)).toString("base64url"),
		y: Buffer.from(publicKey.slice(33)).toString("base64url"),
		d: Buffer.from(secretKey).toString("base64url"),
		kid: "anthers-oauth-dev-ephemeral",
	});
	return cached;
}

/** The JWKS entry for OAuth client authentication, or null when this process has none. */
export function oauthClientJwks(): { keys: OAuthClientPublicJwk[] } | null {
	const key = oauthClientAuthKey();
	return key ? { keys: [key.publicJwk] } : null;
}

/** The keyset the OAuth client authenticates itself with, or undefined for a public client. */
export function oauthClientKeyset(): JoseKey[] | undefined {
	const key = oauthClientAuthKey();
	return key ? [key.joseKey] : undefined;
}

function fromPrivateJwk(jwk: Record<string, unknown>): OAuthClientAuthKey {
	if (jwk.kty !== "EC" || jwk.crv !== "P-256" || typeof jwk.d !== "string") {
		throw new Error("expected an EC P-256 private JWK");
	}
	const secretKey = new Uint8Array(Buffer.from(jwk.d, "base64url"));
	if (secretKey.length !== 32) throw new Error("expected a 32-byte P-256 private scalar");
	const publicKey = p256.getPublicKey(secretKey, false);
	const kid = typeof jwk.kid === "string" && jwk.kid ? jwk.kid : "anthers-oauth-client";
	const x = Buffer.from(publicKey.slice(1, 33)).toString("base64url");
	const y = Buffer.from(publicKey.slice(33)).toString("base64url");
	const publicJwk: OAuthClientPublicJwk = {
		kty: "EC",
		crv: "P-256",
		x,
		y,
		kid,
		alg: "ES256",
		use: "sig",
	};
	const joseKey = new JoseKey({
		kty: "EC",
		crv: "P-256",
		x,
		y,
		d: jwk.d,
		kid,
		alg: "ES256",
	} as never);
	return { joseKey, publicJwk };
}

/** Test seam: forget the cached key after changing the environment. */
export function resetOAuthClientKeyForTesting(): void {
	cached = undefined;
}
