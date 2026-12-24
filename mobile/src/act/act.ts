// Every action stays on the computer it was meant for. A signature covers one stream,
// its nonce and the exact command [D51]. A receipt survives a change of stream.
import { uuid } from "expo-modules-core";
import Link from "../../modules/link";
import type { Frame } from "../../../app/shared/client";
import { type Linked, linkOf, macNow } from "../link";

export function names(args: string[]): [string, string, string] {
  return args[0] === "answer" ? [args[1], args[2], args[3]] : [args[1], "", args[0]];
}

const closed = { ok: false, error: "closed" };
export const unanswered = (r: Frame) => r.error === "closed" || r.error === "timeout" || r.error === "bad_reply";
const ask = (link: Linked, req: object, ms?: number) => link.ask(req, ms).catch(() => closed as Frame);
// A daemon identifies its in-memory receipts in hello. Older Macs have none.
export const epoch = (link: Linked) => (link as Linked & { receipts?: string }).receipts;

async function signature(link: Linked, args: string[], at: number): Promise<Frame> {
  const [session, request, action] = names(args);
  const challenge = await ask(link, { op: "challenge", session, request, action });
  if (link.streamNow() !== at) return closed;
  if (!challenge.ok) return challenge;
  try {
    const sig = await Link.act(link.pk, challenge.nonce, session, request, action, JSON.stringify(args));
    return { ok: true, act: { nonce: challenge.nonce, sig } };
  } catch {
    return link.streamNow() !== at ? closed : { ok: false, error: "notSigned", message: "This iPhone couldn't sign it. Nothing was sent." };
  }
}

const recent = (sent: number) => Date.now() >= sent && Date.now() - sent < 60_000;

/** A long operation may still be running. Only an absent receipt on the same daemon,
 * well inside its retention window, permits another dispatch under the same id. */
async function recover(link: Linked, daemon: string, receipt: string, sent: number): Promise<Frame | null> {
  let missed = 0;
  while (await link.ready(60_000)) {
    if (linkOf(link.pk) !== link || epoch(link) !== daemon) break;
    const result = await ask(link, { op: "challenge", receipt });
    if (result.receipt === "done") return result.reply;
    if (result.receipt === "missing") return recent(sent) ? null : closed;
    if (result.receipt === "running") missed = 0;
    else if (!unanswered(result) || ++missed >= 3) break;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return closed;
}

// Screen and terminal grants are stream-local. Reads need no receipt.
const changes = new Set(["send", "queue", "answer", "stop", "set", "pin", "label", "snooze", "seen", "archive", "restore", "rename", "chips", "command", "space", "folder", "rewind"]);
export async function runOn(mac: string, given: string[], sign = false, ms?: number): Promise<Frame> {
  const args = [...given];
  const link = linkOf(mac);
  const [verb, , how] = args;
  const check = (verb === "delete" || verb === "projects" || verb === "archive") && args.at(-1) === "--check";
  const read = !sign && (check || (verb === "rename" && args.at(-1) === "--preview"));
  const track = !read && (sign ? verb !== "screen" && verb !== "terminal" && verb !== "tabs" : changes.has(verb) || verb === "draft" && how === "retry" || verb === "pins" && !!how || verb === "attach" && how === "add");
  let receipt: string | undefined;
  let daemon: string | undefined;
  let sent = 0;
  let renewed = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (!mac || !(await link.ready(sign || track ? 30_000 : 15_000)) || linkOf(mac) !== link) break;
    const at = link.streamNow();
    if (at < 0) continue;
    // Don't promote another stream between the challenge and command, or lose an
    // older Mac's only reply. A real break still wakes the request immediately.
    const release = sign || track ? link.holdStream() : undefined;
    let reply: Frame;
    try {
      const proof = sign ? await signature(link, args, at) : null;
      if (link.streamNow() !== at || (proof && unanswered(proof))) continue;
      if (proof && !proof.ok) return proof;
      if (receipt && (epoch(link) !== daemon || !recent(sent))) return closed;
      if (track && epoch(link)) {
        receipt ??= uuid.v4();
        daemon ??= epoch(link);
      }
      sent ||= Date.now();
      const timeout = ms ?? (verb === "delete" && !receipt ? 5 * 60_000 : undefined);
      reply = await ask(link, { op: "run", args, act: proof?.act, receipt }, timeout);
    } finally {
      release?.();
    }
    // A nonce the Mac expired or evicted never passed its signature gate.
    if (sign && reply.error === "Needs Face ID" && !renewed && attempt < 2) {
      renewed = true;
      continue;
    }
    if (!unanswered(reply) && reply.receipt !== "running") return reply;
    if (read) continue;
    if (!receipt || !daemon) return closed;
    const answer = await recover(link, daemon, receipt, sent);
    if (answer) return answer;
  }
  return sent ? closed : { ...closed, offline: true };
}

export const signed = (args: string[], ms?: number, mac = macNow()) => runOn(mac, args, true, ms);
