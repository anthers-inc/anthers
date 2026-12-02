// SPDX-License-Identifier: Apache-2.0
/**
 * Move one identity from the alpha node to a beta node.
 *
 * The operator's command for the five-step move, and the move that has to exist because the
 * beta image does not migrate an alpha `/pds`. The source is read with the alpha client; the
 * target is the beta release. Every artifact — the public repo, each space's policy, members,
 * records and blobs — is verified before anything is retired.
 *
 * Usage:
 *   SPACE_MOVE_PASSWORD=… SPACE_MOVE_PLC_TOKEN=… bun run space:move \
 *     --user 12 --to https://new-pds.example --email person@example.com [--handle name.example]
 *
 * `--to` is a beta PDS. The PLC token is minted on the old node with its own
 * `scripts/plc-token.sh` — 🚨 **not** by calling `requestPlcOperationSignature`, which emails the
 * account holder a code that nobody has to act on. `SPACE_MOVE_INVITE` carries the target's
 * invite code when the target requires one for a new account. All three come from the environment
 * rather than the command line, because they are credentials and a shell history is a file.
 *
 * The rehearsal is `space-move-alpha-beta-staging.test.ts`, run against an alpha and a beta
 * container on a private PLC; it moves a space, a blob and a record and then proves a bad PLC
 * token leaves the alpha serving.
 */
import { db } from "@anthers/db/client";
import { users } from "@anthers/db/schema";
import { eq } from "drizzle-orm";
import { moveAccount } from "../services/space-move.js";

interface Args {
	userId: number | null;
	to: string | null;
	email: string | null;
	handle: string | null;
	retire: boolean;
}

function parse(argv: string[]): Args {
	const args: Args = { userId: null, to: null, email: null, handle: null, retire: true };
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--user") args.userId = Number(argv[++i]);
		else if (arg === "--to") args.to = argv[++i] ?? null;
		else if (arg === "--email") args.email = argv[++i] ?? null;
		else if (arg === "--handle") args.handle = argv[++i] ?? null;
		else if (arg === "--no-retire") args.retire = false;
		else throw new Error(`unknown argument ${arg}`);
	}
	if (!args.userId || !args.to || !args.email) {
		throw new Error("name --user <id>, --to <pds url> and --email <address>");
	}
	return args;
}

async function main(): Promise<void> {
	const args = parse(process.argv.slice(2));
	const password = process.env.SPACE_MOVE_PASSWORD;
	const plcToken = process.env.SPACE_MOVE_PLC_TOKEN;
	if (!password) throw new Error("SPACE_MOVE_PASSWORD is unset");
	if (!plcToken) throw new Error("SPACE_MOVE_PLC_TOKEN is unset");

	const [user] = await db
		.select({ handle: users.atprotoHandle })
		.from(users)
		.where(eq(users.id, args.userId as number))
		.limit(1);
	if (!user) throw new Error(`no account ${args.userId}`);

	const result = await moveAccount(args.userId as number, {
		target: {
			pdsUrl: args.to as string,
			email: args.email as string,
			password,
			handle: args.handle ?? user.handle,
			...(process.env.SPACE_MOVE_INVITE ? { inviteCode: process.env.SPACE_MOVE_INVITE } : {}),
		},
		plcToken,
		retire: args.retire,
	});

	console.log(JSON.stringify(result, null, 2));
	if (!result.ok) process.exitCode = 1;
}

await main();
