import { lazy, Suspense, useContext } from "react";

import { useAnswer } from "../../../shared/a2ui/use-answer";
import { A2UI_WORDS } from "../../../shared/words";
import { SessionOfThread } from "../accounts/limit";
import { daemonRun, failure } from "../session/composer";
import type { Item } from "./item";

const Surface = lazy(() => import("../a2ui/Surface").then(({ A2uiSurface }) => ({ default: A2uiSurface })));

export const run = async (args: string[]) => {
  const reply = await daemonRun(args);
  return reply.ok === true ? null : failure(reply);
};

export function A2uiRow({ item }: { item: Extract<Item, { kind: "a2ui" }> }) {
  const session = useContext(SessionOfThread);
  const sessionId = session?.id;
  const { surfaceId } = item;
  const draftKey = JSON.stringify([sessionId, item.id, surfaceId]);
  const { answer, act, skip, retry, edit } = useAnswer({
    session: sessionId, surfaceId, draftKey, answer: item.answer, run: session?.offline || item.inherited ? undefined : run,
  });

  return (
    <div className="min-w-0" aria-busy={answer?.state === "sending"}>
      <Suspense fallback={<p className="text-sm text-muted-foreground" role="status">Loading widget…</p>}>
        <Surface
          key={draftKey}
          draftKey={draftKey}
          surfaceId={surfaceId}
          messages={item.messages}
          fallback={item.fallback}
          answer={answer}
          onAction={act}
          onSkip={skip}
          onRetry={retry}
          onEdit={edit}
        />
      </Suspense>
      {session?.offline && !item.inherited && answer?.state !== "done" && <p className="text-sm text-muted-foreground">{A2UI_WORDS.reconnect}</p>}
    </div>
  );
}
