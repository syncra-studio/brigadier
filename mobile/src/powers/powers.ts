// The powers (D57, crates/daemon/src/remote/powers.rs): the command each signs, and the Mac's words when it refuses.
import type { Frame } from "../../../app/shared/client";
import { failure } from "../../../app/shared/session/run";
import type { ConfirmRow } from "../act/Confirm";

/** A power's words and the exact command signed; `confirm`, the button of the `<Confirm>` asked first where the desktop asks too. */
export type Power = { title: string; body?: string; shown?: string; rows?: readonly ConfirmRow[]; note?: string; args: string[]; confirm?: string; destructive?: boolean };

/** A request the link lost or never sent: the notice strip says so while the computer is away, not a red line [D180]. */
export const NOT_CONNECTED = "Not connected to your computer";

/** The Mac's refusal in its own words ("Turned off for this iPhone on your Mac", …). */
export const refusal = (reply: Record<string, any>) =>
  reply.error === "closed" && !reply.message
    ? NOT_CONNECTED
    : // The Mac's wire word for a signature it didn't take (a stale nonce, a session ended).
      reply.error === "Needs Face ID"
      ? `Your computer didn't take this iPhone's signature. Nothing ran; try again.`
      : // The phone allowlist's wire word (crates/daemon/src/remote/allow.rs `REFUSED`).
        reply.error === "Not from the phone"
        ? "Your computer doesn't allow this from iPhone"
        : failure(reply);

/** A power's command and what to do with the Mac's reply, signed with no prompt [phone-polish D20]. */
/** `start`: what goes with it once it's sent, never for a tap it drops. */
export type Signing = { args: string[]; start?: () => void; then: (reply: Frame) => void };

/** A `!` command through the session's queue: at once between turns, else in its turn; only ever with these flags. */
/** With `slot`, an edited command: it goes only while the Mac holds it (`--edited`), never run a second time. */
export const shellArgs = (id: string, line: string, qid: string, slot?: number) => ["queue", id, "add", line, "--qid", qid, "--shell", ...(slot === undefined ? [] : ["--at", String(slot), "--edited"])];

/**
 * Typing into one of the session's terminal tabs (power (a)): one signature for as long as the phone stays in it. Its
 * shell started at the phone's size if it isn't running; a new tab (`fresh`) made first, behind the Mac's front tab,
 * and its shell then started under the same grant.
 */
export const terminalArgs = (id: string, tab: string, size: { cols: number; rows: number }, fresh = false) => (fresh ? ["tabs", id, "open", tab, "terminal", "--behind"] : terminalStart(id, tab, size));
export const terminalStart = (id: string, tab: string, size: { cols: number; rows: number }) => ["terminal", id, "start", tab, String(size.cols), String(size.rows)];

/** What waits in the queue goes on while the command keeps running. */
export const backgroundArgs = (id: string, cmd: string) => ["queue", id, "background", cmd];
