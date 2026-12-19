// The session a mounted thread view belongs to, so rows keep their own id, mac and snapshot while another thread opens over them.
import { createContext, useContext } from "react";
import type { Session } from "../../../app/shared/thread";
import { thread, threadMacNow } from "../mac/mac";

export type ThreadSession = {
  id: string;
  mac: string;
  session: Session | null;
};

export const SessionOfThread = createContext<ThreadSession | null>(null);

/** The mounted thread's session id, mac and snapshot, falling back to the active thread outside a provider. */
export const useThreadSession = (): ThreadSession => {
  const ctx = useContext(SessionOfThread);
  if (ctx) return ctx;
  const open = thread.get();
  return { id: open?.id ?? "", mac: threadMacNow(), session: open?.session ?? null };
};
