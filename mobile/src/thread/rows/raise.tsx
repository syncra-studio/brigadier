// A button in the chat for something not set up yet, as the desktop's offer/raise.tsx: it puts up the setup card there.
import { useState } from "react";
import { Text, View } from "react-native";
import { OFFER_WORDS as W, type Raise, useRaise } from "../../../../app/shared/offer-state";
import { signed } from "../../act/act";
import { DialogButton } from "../../Button";
import { color } from "../../theme";
import { useThreadSession } from "../session-context";
import { words } from "./offer";
import { ErrorLine, s } from "./parts";

/** `onReady`: what it promised, once nothing is missing; without one it says `done`. */
export function RaiseAction({ to, label, onReady, done = W.ready }: { to: Raise; label: string; onReady?: () => void; done?: string }) {
  const { id, mac } = useThreadSession();
  const { busy, error, raise } = useRaise(id, (args) => signed(args, undefined, mac), words);
  const [ready, setReady] = useState(false);
  if (!id) return null;
  if (to.feature === "browser-import") return <Text style={[s.row, { color: color.mutedForeground }]}>{W.onComputer}</Text>;
  if (ready) return <Text style={[s.row, { color: color.mutedForeground }]}>{done}</Text>;
  return (
    <View style={[s.wrap, s.shrink]}>
      <DialogButton title={label} variant="link-blue" size="inline" busy={busy} onPress={() => void raise(to, onReady ?? (() => setReady(true)))} />
      <ErrorLine error={error} xs />
    </View>
  );
}
