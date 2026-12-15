// Overnight, as the desktop's sessions/overnight.ts and overnight-parts.tsx: its pill after the level pill, behind a
// divider; on the rail in the night what it is at, with I'm back. Each act is signed (power `overnight`) and shown at
// once once the Mac takes it, till the row has it [D30].
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { Overnight, Row } from "../../../app/shared/rows";
import { duration } from "../../../app/shared/words";
import { type NightAct as Act, nightActs as taken, NIGHT_WORDS as N, nightShown, nightStep, putNightAct as put } from "../../../app/shared/session/composer";
import { signed } from "../act/act";
import { DialogButton } from "../Button";
import { Moon } from "../../../app/ui/src/icons";
import { newId } from "../compose/state";
import { color, space } from "../theme";
import { refusal } from "./powers";

/** What the session's overnight is, null off: the last act taken until the row has it. */
function useOvernight(id: string, row: Row | undefined): Overnight | null {
  const mine = useSyncExternalStore(taken.subscribe, () => taken.get().get(id));
  const landed = mine !== undefined && row?.overnight_op === mine.op;
  useEffect(() => {
    if (landed) put(id, null);
  }, [landed, id]);
  return nightShown(row?.overnight ?? null, mine, landed);
}

/**
 * The session's overnight (null off, or for a worker), `ask` for an act, signed with no prompt, and its refusal in the
 * Mac's words. One per composer, so the pill, the rail and /overnight share it.
 */
export function useNight(id: string, row: Row | undefined) {
  const now = useOvernight(id, row?.worker ? undefined : row);
  const [error, setError] = useState<string | null>(null);
  // One act at a time, as its sheet was: a second tap before the Mac answers isn't a second act.
  const going = useRef(false);
  const ask = (act: Act) => {
    if (going.current) return;
    going.current = true;
    setError(null);
    const op = newId();
    void signed(["overnight", id, act, "--op", op]).then((reply) => {
      going.current = false;
      if (reply.ok) put(id, { op, act, at: Date.now() });
      else setError(refusal(reply));
    });
  };
  return { now, ask, error };
}
export type Night = ReturnType<typeof useNight>;


/** On the rail in the night: how long, what it is at, and the way back. */
export function OvernightStrip({ night, connected }: { night: Night; connected: boolean }) {
  const now = night.now?.state === "night" ? night.now : null;
  const [tick, setTick] = useState(Date.now);
  useEffect(() => {
    if (!now) return;
    const timer = setInterval(() => setTick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [now !== null]);
  if (!now) return null;
  return (
    <View style={st.strip} accessibilityLabel={N.pill}>
      <Moon width={17} height={17} color={color.tileViolet} />
      <Text style={st.words} numberOfLines={1}>
        {now.since ? `${duration(tick - now.since)} in` : N.pill}
        <Text style={st.muted}>{nightStep(now)}</Text>
      </Text>
      <DialogButton title={N.imBack} variant="soft" size="sm" disabled={!connected} onPress={() => night.ask("off")} />
    </View>
  );
}

// The strip's px-3.5 py-2 row, I'm back a soft capsule. iOS sizes: 15 pt words.
const st = StyleSheet.create({
  strip: { flexDirection: "row", alignItems: "center", gap: space(2), paddingHorizontal: space(3.5), paddingVertical: space(2) },
  words: { fontSize: 15, color: color.foreground, flex: 1 },
  muted: { color: color.mutedForeground },
});
