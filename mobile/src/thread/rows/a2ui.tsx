import { useSyncExternalStore } from "react";
import { View } from "react-native";
import { useAnswer } from "../../../../app/shared/a2ui/use-answer";
import { A2UI_WORDS } from "../../../../app/shared/words";
import type { Item } from "../../../../app/shared/thread";
import { forMac } from "../../compose/state";
import { macNow } from "../../link";
import { lists } from "../../mac/mac";
import { useThreadSession } from "../session-context";
import { refusal } from "../../powers/powers";
import { space } from "../../theme";
import { A2uiSurface } from "../a2ui/Surface";
import { ErrorLine } from "./parts";

const LOST = "Your answer may not have reached your computer";

export function A2uiRow({ item, session, mac }: { item: Extract<Item, { kind: "a2ui" }>; session?: string; mac?: string }) {
  const open = useThreadSession();
  // Live only in its own loaded thread.
  const live = open.id === session && open.session !== null;
  const ready = useSyncExternalStore(lists.subscribe, () => lists.get().ready && lists.get().mac === mac);
  const readOnly = item.inherited === true || !mac || !ready || !live;
  const { surfaceId } = item;
  const draftKey = JSON.stringify([mac, session, item.id, surfaceId]);
  const run = async (args: string[]) => {
    if (!mac || macNow() !== mac) return A2UI_WORDS.failed;
    const reply = await forMac(mac).run(args).catch(() => null);
    return reply?.ok ? null : !reply || reply.error === "closed" ? LOST : refusal(reply);
  };
  const { answer, act, skip, retry, edit } = useAnswer({ session, surfaceId, draftKey, answer: item.answer, run: readOnly ? undefined : run });

  return (
    <View style={{ gap: space(1.5) }}>
      <A2uiSurface key={draftKey} draftKey={draftKey} session={session} surfaceId={surfaceId} messages={item.messages}
        fallback={item.fallback} answer={answer} onAction={act} onSkip={skip} onRetry={retry} onEdit={edit} />
      {!item.inherited && readOnly && answer?.state !== "done" ? <ErrorLine error={A2UI_WORDS.reconnect} /> : null}
    </View>
  );
}
