// The replies its agent suggests to the latest answer, as the desktop's components/thread/replies.tsx.
import { useSyncExternalStore } from "react";
import { View } from "react-native";
import { MADE_WORDS } from "../../../../app/shared/session/made";
import type { ComposerRow } from "../../../../app/shared/session/queued";
import { sends } from "../../../../app/shared/session/sent";
import { DialogButton } from "../../Button";
import { FadeIn } from "../../compose/motion";
import { forMac } from "../../compose/state";
import { computers } from "../../mac/mac";
import { space } from "../../theme";
import { useThreadSession } from "../session-context";

/** A press sends one as a typed message, the draft kept; one on its way or queued hides them till Rust takes them back. */
export function Replies({ replies }: { replies: readonly string[] }) {
  const { id, mac } = useThreadSession();
  const { uncertain, sends: sending, run } = forMac(mac);
  const going = useSyncExternalStore(uncertain.subscribe, () => uncertain.goingOf(id));
  const ready = useSyncExternalStore(computers.subscribe, () => computers.get()[mac]?.ready ?? false);
  const queued = useSyncExternalStore(computers.subscribe, () => (computers.get()[mac]?.rows.find((row) => row.id === id) as ComposerRow | undefined)?.queue?.items.length);
  if (!id || sends(going).length > 0 || queued) return null;
  return (
    <FadeIn>
      <View accessibilityLabel={MADE_WORDS.replies} style={{ flexDirection: "row", flexWrap: "wrap", gap: space(1.5), paddingTop: space(1) }}>
        {replies.map((reply) => (
          <DialogButton key={reply} title={reply} variant="soft" size="sm" disabled={!ready} onPress={() => void sending.sendMessage(run, id, reply)} />
        ))}
      </View>
    </FadeIn>
  );
}
