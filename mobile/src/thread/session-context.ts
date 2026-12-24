// The session a mounted thread view belongs to, so rows keep their own id, mac and snapshot while another thread opens over them.
import { createContext, useContext, useMemo } from "react";
import type { Session } from "../../../app/shared/thread";
import { thread, threadMacNow } from "../mac/mac";

export type ThreadSession = {
  id: string;
  mac: string;
  session: (Pick<Session, "board" | "tabs" | "rewind"> & Partial<Pick<Session, "items">>) | null;
};

export const SessionOfThread = createContext<ThreadSession | null>(null);

// Only the retry action reads other rows. A streaming token must not invalidate every row's context.
export const ThreadItems = createContext<Session["items"]>([]);

export function useThreadContext(id: string, mac: string, session: Session | null): ThreadSession {
  const { board, tabs, rewind } = session ?? {};
  const loaded = !!session;
  return useMemo(() => ({ id, mac, session: loaded ? { board, tabs, rewind } : null }), [id, mac, loaded, board, tabs, rewind]);
}

/** The mounted thread's session id, mac and snapshot, falling back to the active thread outside a provider. */
export const useThreadSession = (): ThreadSession => {
  const ctx = useContext(SessionOfThread);
  if (ctx) return ctx;
  const open = thread.get();
  return { id: open?.id ?? "", mac: threadMacNow(), session: open?.session ?? null };
};
