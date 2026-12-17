// Fresh signatures (D51, crates/daemon/src/remote/fresh.rs): a lasting answer, a start and each power is signed by this
// iPhone's key over the exact command, once, with a nonce the Mac gave this stream, and no prompt [phone-polish D20].
import Link from "../../modules/link";
import type { Frame } from "../../../app/shared/client";
import { linkOf, macNow } from "../link";

/** What the signature names: an answer's session, request and answer; any other command's session (or new id) and verb. */
export function names(args: string[]): [string, string, string] {
  return args[0] === "answer" ? [args[1], args[2], args[3]] : [args[1], "", args[0]];
}

/**
 * Runs `given` with a fresh signature on computer `mac` (the focused one by default); it never throws. Errors of its own: "notSigned" (U couldn't sign), "closed" (the stream ended or changed: nothing more is sent).
 */
export async function signed(given: string[], ms?: number, mac = macNow()): Promise<Frame> {
  // A copy: what is named, signed and sent can't change underneath.
  const args = [...given];
  const [session, request, action] = names(args);
  const link = linkOf(mac);
  const at = link.streamNow();
  const lost = { ok: false, error: "closed" };
  if (at < 0) return lost;
  try {
    const challenge = await link.ask({ op: "challenge", session, request, action });
    if (!challenge.ok || link.streamNow() !== at) return challenge.ok ? lost : challenge;
    let sig: string;
    try {
      // The argv signed is the one sent: the client's frame holds `args` as this same JSON.
      sig = await Link.act(mac, challenge.nonce, session, request, action, JSON.stringify(args));
    } catch {
      return { ok: false, error: "notSigned", message: "This iPhone couldn't sign it. Nothing was sent." };
    }
    // The signature covers that stream's handshake: on any other it is void, and the command isn't for it.
    if (link.streamNow() !== at) return lost;
    return await new Promise<Frame>((done) => link.request({ op: "run", args, act: { nonce: challenge.nonce, sig } }, done, ms));
  } catch {
    return lost;
  }
}
