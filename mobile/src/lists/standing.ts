import type { Mac } from "../../modules/link";
import { macNow } from "../link";
import type { Status } from "../macs/Macs";

// A lost stream always tries again: still connecting.
const coming = (s: Status | undefined) => s === "connecting" || s === "connected" || s === "lost";
// Not yet tried (launch) counts as connecting too.
const up = (s: Status | undefined) => s === undefined || coming(s);

/** Whether the list's computer (or any, showing all) is still connecting, and if not, the one to say is down. */
export function standingOf(paired: { macs: Mac[]; status: Record<string, Status> } | undefined, pc: string) {
  const trying = !!paired && (pc !== "all" ? up(paired.status[pc]) : paired.macs.some((mac) => up(paired.status[mac.pk])));
  const down = !paired || trying ? undefined : (paired.macs.find((mac) => mac.pk === (pc !== "all" ? pc : macNow())) ?? paired.macs[0]);
  return { trying, down };
}
