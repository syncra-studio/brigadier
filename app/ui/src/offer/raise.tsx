// A button in the chat for something not set up yet: it puts up the setup card there, never Settings. What is one dialog
// and nothing else opens it at once, with no card between.
import { type ReactNode, useContext, useState } from "react";

import { OFFER_WORDS as W, type Raise, useRaise } from "../../../shared/offer-state";
import { SessionOfThread } from "../accounts/limit";
import { ErrorAction } from "../components/thread/error-state";
import { daemonRun } from "../session/composer";
import { KeptHold } from "../thread/kept";
import { StepDialog } from "./open";

/** `onReady`: what it promised, once nothing is missing; without one it says `done`. */
export function RaiseAction({ to, onReady, done = W.ready, children }: { to: Raise; onReady?: () => void; done?: string; children: ReactNode }) {
  const session = useContext(SessionOfThread)?.id;
  const { busy, error, raise } = useRaise(session ?? "", daemonRun);
  const hold = useContext(KeptHold);
  const [ready, setReady] = useState(false);
  const [importing, setImporting] = useState(false);
  if (!session) return null;
  if (ready) return <span className="text-muted-foreground">{done}</span>;
  if (to.feature === "browser-import") {
    const open = () => {
      hold();
      setImporting(true);
    };
    return (
      <>
        <ErrorAction onClick={open}>{children}</ErrorAction>
        <StepDialog name={importing ? "browser-import" : null} onClose={() => setImporting(false)} />
      </>
    );
  }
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
