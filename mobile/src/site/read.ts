// Only unsigned reads can follow a dropped stream. In particular a refused
// path, a signature, opening a tab and starting a shell never take this path.
import type { Frame } from "../../../app/shared/client";
import { canned } from "../compose/state";
import { linkOf, macNow } from "../link";

type Read = ["browse" | "tabs", string] | ["source", string, "files"] | ["source", string, "file" | "find", string] | ["attach", string, "view", string];

export async function readView(args: Read, pk = macNow()): Promise<Frame> {
  const sample = canned.reply?.(args);
  if (sample) return sample;
  const link = linkOf(pk);
  const closed = { ok: false, error: "closed" };
  const req = args[0] === "browse" ? { op: "browse", path: args[1] } : { op: "run", args };
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!(await link.ready(30_000))) return closed;
    const stream = link.streamNow();
    const reply = await link.ask(req).catch(() => closed);
    if (reply.error !== "closed" || link.streamNow() === stream) return reply;
  }
  return closed;
}
