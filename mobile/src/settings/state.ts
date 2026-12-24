// The Mac's Settings and accounts on the phone, power (d) (D57, crates/daemon/src/remote/settings.rs): reads go as they
// are; every change is signed by this iPhone's key over the exact command, with no prompt. Every paired iPhone has the
// power (D55).
import type { Runner } from "../../../app/shared/session/run";
import { changesOver, type Settings } from "../../../app/shared/settings";
import { store } from "../../../app/shared/store";
import { cached, keep, readOrder } from "../cache";
import { macNow } from "../link";
import type { Power } from "../powers/powers";

export { readOrder };

/** Refresh the thread's settings. */
export const loadThreadSettings = (run: Runner) => {
  const pk = macNow();
  const current = readOrder(pk, "thread-settings");
  const keep = keepSettings(pk);
  settings.set(keptOf(pk));
  return run(["settings"]).then((reply) => {
    if (!current()) return;
    if (reply.message_layout === "bubbles" || reply.message_layout === "stacked") keep(reply);
  });
};

/** Each computer's settings as it last gave them, on the device, so its pages open on them while it's asked again [D87, D98]. */
const kepts = new Map<string, ReturnType<typeof changesOver<Settings | null>>>();
export function settingsOf(pk: string) {
  const of = kepts.get(pk) ?? changesOver<Settings | null>({ get: () => cached(pk, "settings"), set: (to) => to && keep(pk, "settings", to) }, (to) => macNow() === pk && settings.set(to));
  kepts.set(pk, of);
  return of;
}
export const keptOf = (pk: string) => settingsOf(pk).now();

/** Capture the computer and request order before a settings read or change starts. */
export function keepSettings(pk = macNow(), changed = false) {
  const current = readOrder(pk, changed ? "settings-change" : "settings");
  return (reply: Record<string, any>) => {
    if (!current()) return false;
    if (changed) readOrder(pk, "settings")();
    kept(reply, pk);
    return true;
  };
}

export const onOff = (on: boolean) => (on ? "On" : "Off");

/** The Mac's settings as its last reply gave them, once read. */
export const settings = store<Settings | null>(null);

/** A reply that holds the whole of Settings (`settings`, and each change of one) keeps it. */
function kept(reply: Record<string, any>, pk: string) {
  if (reply.ok && typeof reply.default_level === "string") settingsOf(pk).land(reply as Settings);
}

/** The sheet before a change: what it is, its value whole, the command it signs. */
export const change = (what: string, value: string, args: string[], body = `It changes on your computer at once.`): Power => ({
  title: `Change this on your computer?`,
  body,
  shown: `${what}: ${value}`,
  args,
});

/** Two minutes of a sign-in or install on the Mac, read again this often while it runs, as the desktop's. */
export const RECHECK_MS = 2000;
