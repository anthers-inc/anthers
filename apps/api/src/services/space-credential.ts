// SPDX-License-Identifier: Apache-2.0
/**
 * The user's side of a gated space read, on the protocol's own reader.
 *
 * The order is the protocol's and none of it is optional: the user's PDS mints a delegation
 * token for the space, the space's authority exchanges it (with the app's attestation, when it
 * asks for one) for a credential bound to a fresh P-256 key, the reader presents that
 * credential with an HTTP message signature, and the authority MACs the answer for the
 * author's KEM key. A read that skips a step is not a read with less proof; it is a different
 * request the authority refuses.
 *
 * ⭐ **This is `@atproto/lex-space`'s `SpaceReader`, not a second implementation.** The beta
 * changed the credential exchange to `authorizeSpaceSync` and the record MAC to
 * `Accept-Signature`/RFC 9421, so the alpha's hand-rolled delegation, key share and MAC code
 * was replaced rather than retyped. What stays ours is the app's attestation key and the
 * answer to whether the user may read at all.
 */
import { creatorSpaceType } from "@anthers/shared/lexicons";
import { type Agent, buildAgent } from "@atproto/lex-client";
import { type Space, space as spaceSchema } from "@atproto/lex-schema";
import {
	type AtprotoDidResolver,
	clientAttestationProviderFor,
	delegationTokenProviderFor,
	SpaceReader,
} from "@atproto/lex-space";
import { type DidString, type NsidString, SpaceRef } from "@atproto/syntax";
import { p256 } from "@noble/curves/nist.js";
import type { SpaceRecord } from "./atproto-space.js";
import { normalizeSpaceRef } from "./atproto-space.js";
import type { ClientSigningKey } from "./client-attestation.js";

/** Everything the user's session has to know: whose server, and the bearer it answers to. */
export interface SpaceReaderSession {
	did: string;
	pdsUrl: string;
	token: string;
}

export interface SpaceReadInput {
	reader: SpaceReaderSession;
	creatorDid: string;
	/** The space authority's host — the creator's PDS. Kept for the caller's own logging. */
	creatorPdsUrl?: string;
	space: string;
	collection: string;
	rkey: string;
	/** The expected record address, which the caller checks the read-back against. */
	expectedUri: string;
	/** The app's client id and key; both are null when the app cannot attest. */
	clientId: string | null;
	clientKey: ClientSigningKey | null;
	fetchImpl?: typeof fetch;
	/** Resolves the space authority and its KEM key; a staging test injects the private PLC. */
	didResolver?: AtprotoDidResolver;
}

export interface SpaceReadResult {
	record: SpaceRecord & { value: unknown };
}

/** Why a gated read could not be completed. The route maps these, never a raw message. */
export type SpaceReadFailure =
	| "client_not_configured"
	| "no_kem_key"
	| "mac_mismatch"
	| "wrong_record";

export class SpaceReadError extends Error {
	constructor(
		readonly code: SpaceReadFailure | "request",
		message: string,
		readonly cause?: unknown,
	) {
		super(message);
		this.name = "SpaceReadError";
	}
}

/** The schema a creator space is read under. */
function creatorSpaceSchema(spaceType: string): Space {
	if (spaceType === "org.anthers.creatorSpace") return creatorSpaceType as unknown as Space;
	return spaceSchema("any", spaceType as NsidString, []);
}

/** The agent a reader acts as, over the bearer its PDS issued. */
function readerAgent(reader: SpaceReaderSession, fetchImpl?: typeof fetch): Agent {
	return buildAgent({
		did: reader.did as DidString,
		service: reader.pdsUrl,
		headers: { Authorization: `Bearer ${reader.token}` },
		...(fetchImpl ? { fetch: fetchImpl } : {}),
	});
}

/**
 * The attestation signer over the app's own P-256 key.
 *
 * The SDK builds the token's header and payload and asks for a JWS; the signature is the same
 * ES256 one the OAuth client publishes in its JWKS, so the authority verifies it by the client
 * id it was given.
 */
function attestationSigner(key: ClientSigningKey): {
	createJwt: (header: object, payload: object) => Promise<string>;
} {
	return {
		async createJwt(header, payload) {
			const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
			const signingInput = `${encode(header)}.${encode(payload)}`;
			const signature = p256.sign(new TextEncoder().encode(signingInput), key.secretKey, {
				lowS: true,
			});
			return `${signingInput}.${Buffer.from(signature).toString("base64url")}`;
		},
	};
}

export async function readSpaceRecord(input: SpaceReadInput): Promise<SpaceReadResult> {
	const ref = SpaceRef.parse(normalizeSpaceRef(input.space));
	const agent = readerAgent(input.reader, input.fetchImpl);

	const clientAttestationProvider =
		input.clientId && input.clientKey
			? clientAttestationProviderFor(input.clientId, attestationSigner(input.clientKey) as never)
			: undefined;

	const reader = SpaceReader.openSpace(creatorSpaceSchema(ref.spaceType), ref, {
		delegationTokenProvider: delegationTokenProviderFor(agent),
		...(clientAttestationProvider ? { clientAttestationProvider } : {}),
		...(input.fetchImpl ? { fetch: input.fetchImpl } : {}),
		...(input.didResolver ? { didResolver: input.didResolver } : {}),
	});

	try {
		const answer = await reader.getRecord(input.collection as NsidString, input.rkey, {
			repo: input.creatorDid as DidString,
		});
		const record = answer.body as SpaceRecord & { value: unknown };
		if (record.uri && record.uri !== input.expectedUri) {
			throw new SpaceReadError("wrong_record", `read ${record.uri}, expected ${input.expectedUri}`);
		}
		return { record };
	} catch (error) {
		if (error instanceof SpaceReadError) throw error;
		throw new SpaceReadError(
			"request",
			error instanceof Error ? error.message : String(error),
			error,
		);
	}
}
