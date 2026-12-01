// The base behind its upstream, as the desktop's card (panel/card.tsx) [D6, D10]: "main is 3 behind origin/main" with
// Update, "Updating main…" while it runs, then why it didn't rebase, with Ask the agent; Rust's refusal with Try again.
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { askAgentText, askAgentWords, behindLine, type Freshness, UNREBASED, type Unrebased } from "../../../app/shared/update";
import { Spinner, Warning } from "../../../app/ui/src/icons";
import { Spin } from "../compose/motion";
import { forMac } from "../compose/state";
import { refusal } from "../powers/powers";
import { color } from "../theme";
import { Line, st } from "./Sheet";

type Updated = { base: string; why: Unrebased | null } | { base: string; error: string };

/** `onAsked`: the agent was sent the rebase, so its thread shows it; `onUpdated`: Rust ran Update, so the checkout may have moved. */
export function Update({ id, onAsked, onUpdated }: { id: string; onAsked: () => void; onUpdated: () => void }) {
  const { run, sends } = forMac();
  const [fresh, setFresh] = useState<Freshness | null>(null);
  const [updating, setUpdating] = useState(false);
  const [updated, setUpdated] = useState<Updated | null>(null);
  // The truth's read refused or lost: said with Try again, never taken for "not behind".
  const [unread, setUnread] = useState<string | null>(null);
  const read = () => void run(["source", id, "truth"]).then((reply) => (reply.ok ? (setFresh(reply.truth?.base ?? null), setUnread(null)) : setUnread(refusal(reply))));
  useEffect(read, [id]);
  const update = () => {
    const base = fresh?.name ?? "";
    setUpdating(true);
    setUpdated(null);
    void run(["source", id, "update"]).then((reply) => {
      setUpdating(false);
      setUpdated(reply.ok ? { base, why: reply.why ?? null } : { base, error: refusal(reply) });
      read();
      if (reply.ok) onUpdated();
    });
  };
  const link = (title: string, onPress: () => void) => (
    <Pressable accessibilityRole="button" hitSlop={8} onPress={onPress}>
      <Text style={st.link}>{title}</Text>
    </Pressable>
  );
  const warn = <Warning className="size-icon-sm text-warning" />;
  const why = updated && "why" in updated && updated.why ? { why: updated.why, base: updated.base } : null;
  const error = updated && "error" in updated ? updated.error : null;
  // Nothing to say: no row, so the sheet's gap isn't taken.
  if (!(fresh?.behind && fresh.upstream) && !why && !error && !unread) return null;
  return (
    <View>
      {fresh?.behind && fresh.upstream ? (
        <Line icon={updating ? <Spin><Spinner className="size-icon-xs text-muted-foreground" /></Spin> : null} end={updating ? null : link("Update", update)}>
          <Text style={st.muted} numberOfLines={1}>{behindLine(fresh, updating)}</Text>
        </Line>
      ) : null}
      {unread ? (
        <Line icon={warn} end={link("Try again", read)}>
          <Text style={[st.muted, { color: color.warning }]}>{`Couldn't read whether the base is behind: ${unread}`}</Text>
        </Line>
      ) : null}
      {error ? (
        <Line icon={warn} end={link("Try again", update)}>
          <Text style={[st.muted, { color: color.warning }]}>{error}</Text>
        </Line>
      ) : null}
      {why ? (
        <Line icon={why.why === "conflict" ? warn : null}>
          <Text style={[st.muted, why.why === "conflict" && { color: color.warning }]}>{UNREBASED[why.why](why.base)}</Text>
        </Line>
      ) : null}
      {why && why.why !== "branch" ? (
        <Line>{link(askAgentWords(why.why), () => (setUpdated(null), void sends.sendMessage(run, id, askAgentText(why.base)), onAsked()))}</Line>
      ) : null}
    </View>
  );
}
