// SPDX-License-Identifier: Apache-2.0
/**
 * Where a mail screen's sends really go, in one sentence.
 *
 * The Email Library and the one-off tool both answer this from the server's own `transport`,
 * which `services/email.ts` computes with the same function `sendEmail` uses. Keeping the words
 * in one component is what stops one screen from saying "sent" while the other remembers the
 * session's mail catcher. The type is the server's shape, mirrored beside the sentence that reads
 * it rather than re-declared in each page.
 */
export type MailTransport =
	| { kind: "mail-catcher"; url: string }
	| { kind: "provider" }
	| { kind: "none" };

export function TransportNote({ transport }: { transport: MailTransport }) {
	if (transport.kind === "mail-catcher") {
		return (
			<>
				In this session it lands in the local mail catcher (Mailpit) at{" "}
				<a className="link break-all" href={transport.url} target="_blank" rel="noreferrer">
					{transport.url}
				</a>
				, not a real inbox.
			</>
		);
	}
	if (transport.kind === "provider") {
		return <>This console is configured to send through Resend, so a send reaches a real inbox.</>;
	}
	return (
		<>No mail catcher or provider key is configured in this session, so a send goes nowhere.</>
	);
}
