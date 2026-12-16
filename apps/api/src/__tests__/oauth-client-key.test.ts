// SPDX-License-Identifier: Apache-2.0
/**
 * The OAuth client-authentication key and the confidential client metadata it produces.
 *
 * The key is what moves Anthers from a public OAuth client (two-week sessions) to a
 * confidential client (`private_key_jwt`, two-year sessions). It must remain separate from the
 * Spaces attestation key, publish only its public half, and fall back to a working public
 * client when a deployment lacks it rather than breaking sign-in.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { p256 } from "@noble/curves/nist.js";
import {
	buildClientMetadata,
	getAtprotoClient,
	setAtprotoClient,
} from "../services/atproto-client.js";
import { resetClientSigningKeyForTesting } from "../services/client-attestation.js";
import {
	oauthClientAuthKey,
	oauthClientJwks,
	oauthClientKeyset,
	resetOAuthClientKeyForTesting,
} from "../services/oauth-client-key.js";

const SAVED = {
	ATPROTO_CLIENT_ID: process.env.ATPROTO_CLIENT_ID,
	ATPROTO_CLIENT_JWK: process.env.ATPROTO_CLIENT_JWK,
	ATPROTO_OAUTH_CLIENT_JWK: process.env.ATPROTO_OAUTH_CLIENT_JWK,
	BASE_URL: process.env.BASE_URL,
	FRONTEND_URL: process.env.FRONTEND_URL,
};

function privateJwk(kid: string): Record<string, string> {
	const secretKey = p256.utils.randomSecretKey();
	const publicKey = p256.getPublicKey(secretKey, false);
	return {
		kty: "EC",
		crv: "P-256",
		x: Buffer.from(publicKey.slice(1, 33)).toString("base64url"),
		y: Buffer.from(publicKey.slice(33)).toString("base64url"),
		d: Buffer.from(secretKey).toString("base64url"),
		kid,
	};
}

beforeEach(() => {
	delete process.env.ATPROTO_CLIENT_ID;
	delete process.env.FRONTEND_URL;
	delete process.env.BASE_URL;
	delete process.env.ATPROTO_CLIENT_JWK;
	delete process.env.ATPROTO_OAUTH_CLIENT_JWK;
	resetClientSigningKeyForTesting();
	resetOAuthClientKeyForTesting();
	setAtprotoClient(undefined);
});

afterEach(() => {
	for (const [key, value] of Object.entries(SAVED)) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	resetClientSigningKeyForTesting();
	resetOAuthClientKeyForTesting();
	setAtprotoClient(undefined);
});

describe("the OAuth client-authentication key", () => {
	it("derives the public half from the filed private JWK and never publishes d", () => {
		process.env.ATPROTO_OAUTH_CLIENT_JWK = JSON.stringify(privateJwk("anthers-oauth-test"));
		process.env.BASE_URL = "https://anthers.org";
		resetOAuthClientKeyForTesting();
		const key = oauthClientAuthKey();
		expect(key).not.toBeNull();
		expect(key?.publicJwk).toMatchObject({
			kty: "EC",
			crv: "P-256",
			kid: "anthers-oauth-test",
			alg: "ES256",
			use: "sig",
		});
		expect(key?.joseKey.algorithms).toEqual(["ES256"]);
		const privateKeyJwk = key?.joseKey.privateJwk as unknown as Record<string, unknown> | undefined;
		const secretKey = new Uint8Array(Buffer.from(String(privateKeyJwk?.d), "base64url"));
		const publicKey = p256.getPublicKey(secretKey, false);
		expect(key?.publicJwk.x).toBe(Buffer.from(publicKey.slice(1, 33)).toString("base64url"));
		expect(key?.publicJwk.y).toBe(Buffer.from(publicKey.slice(33)).toString("base64url"));
		const published = oauthClientJwks()?.keys[0] as unknown as Record<string, unknown>;
		expect(published).toBeDefined();
		expect(published.d).toBeUndefined();
		expect(oauthClientKeyset()?.map((joseKey) => joseKey.kid)).toEqual(["anthers-oauth-test"]);
	});

	it("declares private_key_jwt and publishes both public keys beside the attestation key", () => {
		process.env.ATPROTO_CLIENT_JWK = JSON.stringify(privateJwk("anthers-spaces-test"));
		process.env.ATPROTO_OAUTH_CLIENT_JWK = JSON.stringify(privateJwk("anthers-oauth-test"));
		process.env.BASE_URL = "https://anthers.org";
		resetClientSigningKeyForTesting();
		resetOAuthClientKeyForTesting();
		const metadata = buildClientMetadata() as {
			token_endpoint_auth_method?: string;
			token_endpoint_auth_signing_alg?: string;
			jwks?: { keys: { kid?: string; d?: string }[] };
		};
		expect(metadata.token_endpoint_auth_method).toBe("private_key_jwt");
		expect(metadata.token_endpoint_auth_signing_alg).toBe("ES256");
		expect(metadata.jwks?.keys.map((key) => key.kid)).toEqual(
			expect.arrayContaining(["anthers-spaces-test", "anthers-oauth-test"]),
		);
		expect(metadata.jwks?.keys.every((key) => key.d === undefined)).toBe(true);
	});

	it("builds a confidential client whose keyset carries the signing key", () => {
		process.env.ATPROTO_OAUTH_CLIENT_JWK = JSON.stringify(privateJwk("anthers-oauth-test"));
		process.env.BASE_URL = "https://anthers.org";
		resetOAuthClientKeyForTesting();
		const client = getAtprotoClient();
		expect(client.clientMetadata.token_endpoint_auth_method).toBe("private_key_jwt");
		expect(client.jwks.keys.map((key) => key.kid)).toEqual(["anthers-oauth-test"]);
	});

	it("keeps the loopback development client public and self-consistent", () => {
		process.env.ATPROTO_OAUTH_CLIENT_JWK = JSON.stringify(privateJwk("anthers-oauth-dev"));
		process.env.BASE_URL = "http://localhost:8000";
		resetOAuthClientKeyForTesting();
		const metadata = buildClientMetadata() as {
			client_id?: string;
			token_endpoint_auth_method?: string;
			jwks?: unknown;
		};
		expect(metadata.client_id?.startsWith("http://localhost?")).toBe(true);
		expect(metadata.token_endpoint_auth_method).toBe("none");
		expect(metadata.jwks).toBeUndefined();
	});

	it("generates an ephemeral key for a checkout with a discoverable client id", () => {
		process.env.ATPROTO_CLIENT_ID = "https://anthers.org/api/atproto/client-metadata.json";
		delete process.env.FRONTEND_URL;
		resetOAuthClientKeyForTesting();
		const key = oauthClientAuthKey();
		expect(key?.publicJwk.kid).toBe("anthers-oauth-dev-ephemeral");
		const metadata = buildClientMetadata() as { token_endpoint_auth_method?: string };
		expect(metadata.token_endpoint_auth_method).toBe("private_key_jwt");
	});

	it("falls back to a public client when a deployment has no key", () => {
		process.env.FRONTEND_URL = "https://anthers.org";
		resetOAuthClientKeyForTesting();
		expect(oauthClientAuthKey()).toBeNull();
		const metadata = buildClientMetadata() as {
			token_endpoint_auth_method?: string;
			token_endpoint_auth_signing_alg?: string;
			jwks?: unknown;
		};
		expect(metadata.token_endpoint_auth_method).toBe("none");
		expect(metadata.token_endpoint_auth_signing_alg).toBeUndefined();
		expect(metadata.jwks).toBeUndefined();
	});
});
