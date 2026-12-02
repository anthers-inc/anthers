// SPDX-License-Identifier: Apache-2.0
/**
 * The move's account creation carries the target's invite code.
 *
 * 🚨 **What this suite exists to catch: a target that requires an invite, and a move that does not
 * send one.** The beta's `createAccount` refuses with `InvalidInviteCode` when the target has
 * invites on, and it has no service-auth bypass — so a production node refuses the account even
 * though the source server authorized the move. The field is one line in a request body, which is
 * exactly the kind of line that goes missing: the integration rehearsal only covers it when the
 * lab happens to be running with invites enabled, and production always is.
 *
 * ⚠️ **No network is touched.** The source session is passed in, and the target's answers come
 * from a `fetchImpl` stub, so the only real work here is the request `moveAccount` builds.
 */
import { afterAll, describe, expect, it } from "bun:test";
import { moveAccount } from "../services/space-move.js";
import { createAccount } from "./account-fixture";
import { purgeAccountsCreatedHere } from "./cleanup";

purgeAccountsCreatedHere();
afterAll(() => purgeAccountsCreatedHere());

const RUN = `mi${Date.now().toString(36)}`;
const TARGET = "https://target.example.test";
const SOURCE = "https://source.example.test";
const INVITE = "invite-code-under-test";

interface Captured {
	createAccountBody: Record<string, unknown> | null;
}

/**
 * Answers the three calls before the DID move, then refuses — the point is the request
 * `createAccount` carries, not the rest of the flow.
 */
function stubTarget(): { fetchImpl: typeof fetch; captured: Captured } {
	const captured: Captured = { createAccountBody: null };
	const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input instanceof Request ? input.url : input));
		const method = url.pathname.replace("/xrpc/", "");
		if (method === "com.atproto.server.describeServer") {
			return Response.json({ did: "did:web:target.example.test" });
		}
		if (method === "com.atproto.server.getServiceAuth") {
			return Response.json({ token: "service-token" });
		}
		if (method === "com.atproto.server.createAccount") {
			captured.createAccountBody = JSON.parse(String(init?.body ?? "{}"));
			return Response.json({
				did: captured.createAccountBody?.did,
				accessJwt: "access",
				refreshJwt: "refresh",
				handle: captured.createAccountBody?.handle,
			});
		}
		return Response.json({ error: "NotImplemented" }, { status: 503 });
	}) as typeof fetch;
	return { fetchImpl, captured };
}

async function moveWith(inviteCode: string | undefined) {
	const account = await createAccount(`${RUN}${inviteCode ? "y" : "n"}`, {
		email: `${RUN}${inviteCode ? "y" : "n"}@example.test`,
	});
	const { fetchImpl, captured } = stubTarget();
	const result = await moveAccount(account.userId, {
		target: {
			pdsUrl: TARGET,
			email: `${RUN}@example.test`,
			password: `move-${crypto.randomUUID()}`,
			...(inviteCode ? { inviteCode } : {}),
			handle: account.handle,
		},
		plcToken: "plc-token",
		resolveSession: async () => ({
			session: { did: account.did, pdsUrl: SOURCE, token: "source-token" },
		}),
		fetchImpl,
	});
	return { result, captured };
}

describe("the move's createAccount request", () => {
	it("carries the target's invite code when the target requires one", async () => {
		const { result, captured } = await moveWith(INVITE);
		// The flow stops at the DID move, which the stub refuses; the account step is the subject.
		if (result.ok) throw new Error("the move should not complete against a stub target");
		expect(result.stages.find((s) => s.name === "create account on the target")?.ok).toBe(true);
		expect(captured.createAccountBody?.inviteCode).toBe(INVITE);
	});

	it("omits the field when the target takes new accounts without one", async () => {
		const { captured } = await moveWith(undefined);
		expect(captured.createAccountBody).not.toBeNull();
		expect(captured.createAccountBody && "inviteCode" in captured.createAccountBody).toBe(false);
	});
});
