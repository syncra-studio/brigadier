import { lazy, Suspense, useCallback, useContext, useRef, useState } from "react";

import { a2uiActionArgs, type A2uiAction } from "../../../shared/a2ui";
import { A2UI_WORDS } from "../../../shared/words";
import { SessionOfThread } from "../accounts/limit";
import { ErrorLine } from "../components/error-line";
import { daemonRun, failure } from "../session/composer";
import type { Item } from "./item";

const Surface = lazy(() => import("../a2ui/Surface").then(({ A2uiSurface }) => ({ default: A2uiSurface })));

export function A2uiRow({ item }: { item: Extract<Item, { kind: "a2ui" }> }) {
  const session = useContext(SessionOfThread);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const sending = useRef(false);
  const sessionId = session?.id;
  const { surfaceId } = item;
  const draftKey = JSON.stringify([sessionId, item.id, surfaceId]);
  const canAct = sessionId !== undefined && !session?.offline && !item.inherited;

  const send = useCallback(async (action: A2uiAction) => {
    if (!sessionId || !canAct || sending.current) return;
    sending.current = true;
    setError(null);
    setPending(true);
    try {
      const reply = await daemonRun(a2uiActionArgs(sessionId, surfaceId, action));
      if (reply.ok !== true) setError(failure(reply));
    } catch {
      setError("The widget response couldn’t be sent.");
    } finally {
      sending.current = false;
      setPending(false);
    }
  }, [canAct, sessionId, surfaceId]);

  return (
    <div className="min-w-0" aria-busy={pending}>
      <Suspense fallback={<p className="text-sm text-muted-foreground" role="status">Loading widget…</p>}>
        <Surface
          key={draftKey}
          draftKey={draftKey}
          session={sessionId}
          surfaceId={surfaceId}
          messages={item.messages}
          fallback={item.fallback}
          onAction={canAct ? send : undefined}
          pending={pending}
        />
      </Suspense>
      {session?.offline && !item.inherited && <p className="text-sm text-muted-foreground">{A2UI_WORDS.reconnect}</p>}
      <ErrorLine error={error} size="sm" />
    </div>
  );
}
