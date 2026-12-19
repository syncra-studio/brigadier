import { useRef, useState, useSyncExternalStore } from "react";
import { View } from "react-native";
import { a2uiActionArgs, type A2uiAction } from "../../../../app/shared/a2ui";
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

export function A2uiRow({ item, session, mac }: { item: Extract<Item, { kind: "a2ui" }>; session?: string; mac?: string }) {
  const open = useThreadSession();
  // Live only in its own loaded thread.
  const live = open.id === session && open.session !== null;
  const ready = useSyncExternalStore(lists.subscribe, () => lists.get().ready && lists.get().mac === mac);
  const readOnly = item.inherited === true || !mac || !ready || !live;
  const sending = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { surfaceId } = item;
  const draftKey = JSON.stringify([mac, session, item.id, surfaceId]);
  const submit = async (action: A2uiAction) => {
    if (!session || !mac || readOnly || sending.current || macNow() !== mac || open.id !== session) return;
    sending.current = true;
    setPending(true);
    setError(null);
    try {
      const reply = await forMac(mac).run(a2uiActionArgs(session, surfaceId, action));
      if (!reply.ok) setError(reply.error === "closed" ? "Your action may not have reached your computer" : refusal(reply));
    } catch {
      setError("Your action may not have reached your computer");
    } finally {
      sending.current = false;
      setPending(false);
    }
  };

  return (
    <View style={{ gap: space(1.5) }}>
      <A2uiSurface key={draftKey} draftKey={draftKey} session={session} surfaceId={surfaceId} messages={item.messages}
        fallback={item.fallback} pending={pending} onAction={readOnly ? undefined : submit} />
      {!item.inherited && readOnly ? <ErrorLine error={A2UI_WORDS.reconnect} /> : null}
      <ErrorLine error={error} />
    </View>
  );
}
