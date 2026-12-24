// The open session read up to the end its row shows, as the desktop's sidebar/seen.ts: on opening it, on each later
// end while it stays in front, and again once signed in after a lost stream. That clears its dot here and on the Mac.
import { useIsFocused } from "@react-navigation/native";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { linkOf } from "../link";
import { actionsOf } from "../lists/actions";
import { computers } from "../mac/mac";
import { sheet } from "../sheets/open";
import { useUnderSheet } from "../sheets/Sheet";

const onApp = (listener: () => void) => {
  const sub = AppState.addEventListener("change", listener);
  return () => sub.remove();
};

/**
 * Only while it is looked at: the app in front, its screen not under another pushed over it nor a sheet or a full-screen one. One the
 * user marked unread while here stays so till it's opened again, as the desktop's `keptUnread`.
 */
export function useSeen(id: string | undefined, pk: string) {
  const row = () => (id ? computers.get()[pk]?.rows.find((each) => each.id === id) : undefined);
  // A mockup's news is seen in its tab on the Mac, as the desktop's sidebar/seen.ts [mockup-rebuild D7].
  const finished = useSyncExternalStore(computers.subscribe, () => row()?.finished ?? -1);
  const unread = useSyncExternalStore(computers.subscribe, () => row()?.mark === "unread");
  const conn = useSyncExternalStore(computers.subscribe, () => (computers.get()[pk]?.ready ? linkOf(pk).shownNow() : -1));
  const active = useSyncExternalStore(onApp, () => AppState.currentState === "active");
  const covered = useSyncExternalStore(sheet.subscribe, () => sheet.get() !== null);
  const focused = useIsFocused();
  const under = useUnderSheet();
  const looked = focused && !under && !covered && active;
  // Read at `finished` while here: unread again at the same end is the user's own mark.
  const kept = useRef<{ id?: string; pk?: string; read?: number; unread: boolean }>({ unread: false });
  useEffect(() => {
    if (kept.current.id !== id || kept.current.pk !== pk) kept.current = { id, pk, unread: false };
    if (!unread) kept.current.read = finished;
    else if (kept.current.read === finished) kept.current.unread = true;
    if (id && finished >= 0 && conn >= 0 && looked && !kept.current.unread) actionsOf(pk).seen(id, finished);
  }, [id, pk, finished, unread, conn, looked]);
}
