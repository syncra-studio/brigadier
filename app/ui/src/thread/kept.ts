import { createContext, useContext, useState } from "react";

import { SessionOfThread } from "../accounts/limit";

// Open or closed, by session and key, kept while rows unmount as they scroll out of view; a row of one session never
// opens as another's with the same key. Outside a thread (a review's own switches), the app's.
// shortcut: never cleared; drop a session's with it once that matters.
const kept = new Map<string, boolean>();
const scoped = (key: string, session: string | undefined) => `${session ?? ""}\n${key}`;

/** Sets a kept state from outside its row (find folding back what it opened, the row maybe unmounted), in session `session`. */
export const setKept = (key: string, open: boolean, session?: string) => kept.set(scoped(key, session), open);

/** The thread's: a row opened or closed by hand holds the view where it is, so its height change never scrolls it. */
export const KeptHold = createContext<() => void>(() => {});

export function useKept(key: string, initial = false): [boolean, (open: boolean) => void] {
  const at = scoped(key, useContext(SessionOfThread)?.id);
  const [open, setOpen] = useState(() => kept.get(at) ?? initial);
  const hold = useContext(KeptHold);
  return [
    open,
    (next) => {
      if (next !== open) hold();
      kept.set(at, next);
      setOpen(next);
    },
  ];
}
