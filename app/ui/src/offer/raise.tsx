// A button in the chat for something not set up yet: it puts up the setup card there, never Settings.
import { type ReactNode, useContext, useState } from "react";

import { OFFER_WORDS as W, type Raise, useRaise } from "../../../shared/offer-state";
import { SessionOfThread } from "../accounts/limit";
import { ErrorAction } from "../components/thread/error-state";
import { daemonRun } from "../session/composer";

/** `onReady`: what it promised, once nothing is missing; without one it says `done`. */
export function RaiseAction({ to, onReady, done = W.ready, children }: { to: Raise; onReady?: () => void; done?: string; children: ReactNode }) {
  const session = useContext(SessionOfThread)?.id;
  const { busy, error, raise } = useRaise(session ?? "", daemonRun);
  const [ready, setReady] = useState(false);
  if (!session) return null;
  if (ready) return <span className="text-muted-foreground">{done}</span>;
  return (
    <>
      <ErrorAction disabled={busy} onClick={() => void raise(to, onReady ?? (() => setReady(true)))}>
        {busy ? <span className="shimmer">{W.checking}</span> : children}
      </ErrorAction>
      {error && (
        <span role="alert" className="ms-1.5 text-destructive">
          {error}
        </span>
      )}
    </>
  );
}
