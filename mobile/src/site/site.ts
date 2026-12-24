// The site preview's connections over the link [D5, D9, D12, D16]: each one the web view opens through the native
// proxy (modules/site) goes to the computer as `tcp_*` frames, where the daemon reaches the session's port on loopback
// (crates/daemon/src/remote/site.rs); what the site sends comes back as `{tcp, n, z|d}` and is acked once handed over.
import type { Frame } from "../../../app/shared/client";
import Site from "../../modules/site";
import { onClosed, onMoved, request, send } from "../link";

const live = new Set<number>();

const quiet = (frame: object) => {
  try {
    send(frame);
    return true;
  } catch {
    return false;
  }
};

Site.addListener("open", ({ cid, port }) => {
  live.add(cid);
  const refused = () => (live.delete(cid), Site.end(cid));
  try {
    // Each connection names its port: the computer reaches only one it granted [phone D70].
    request({ op: "tcp_open", cid, port }, (reply) => reply.ok || refused());
  } catch {
    refused();
  }
});
Site.addListener("data", ({ cid, b }) => live.has(cid) && !quiet({ op: "tcp", cid, d: b }) && Site.end(cid));
Site.addListener("close", ({ cid }) => live.delete(cid) && quiet({ op: "tcp_close", cid }));

// The stream ended, or moved to a better way: every connection went with it.
const endAll = () => {
  for (const cid of live) Site.end(cid);
  live.clear();
};
onClosed(endAll);
onMoved(endAll);

/** A computer's frame for one connection (mac.ts routes `tcp` frames here). */
export function onTcp(frame: Frame) {
  const cid = frame.tcp as number;
  if (frame.end) return void (live.delete(cid), Site.end(cid));
  Site.deliver(cid, frame.z ?? frame.d, frame.z !== undefined);
  // shortcut: acks on hand-over, not once the web view read it, so a page that stops reading a stream queues it natively; ack on native send completion if that shows up.
  quiet({ op: "tcp_ack", cid, n: frame.n });
}
