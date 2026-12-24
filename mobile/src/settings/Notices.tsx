// This phone's own notifications: whether iOS shows them, and any computer that couldn't be told where to send them.
import { useEffect, useSyncExternalStore } from "react";
import { Linking, Platform, View } from "react-native";
import { Bell } from "../../../app/ui/src/icons/settings";
import { DialogButton } from "../Button";
import { allowNotices, checkNotices, notices, retryNotices } from "../push";
import { color } from "../theme";
import { Row, st } from "./parts";

/** This row's name, and what Settings search finds it by: the computer's own page is "Notifications". */
export const NOTICE_ROW = `Notifications on this ${Platform.OS === "ios" && Platform.isPad ? "iPad" : "iPhone"}`;
const WORDS = {
  on: { label: NOTICE_ROW, line: "On. You hear when work is done or needs you." },
  blocked: { label: "Notifications are off", line: "Turn them on in Settings to hear when work is done or needs you" },
  hidden: { label: "Notifications are allowed but don't show", line: "Turn on Lock Screen, Notification Center or Banners for Brigadier in Settings" },
  unasked: { label: "Notifications aren't on yet", line: "Allow them to hear when work is done or needs you" },
} as const;

export function NoticeRow({ computers }: { computers: Record<string, string> }) {
  const { allowed, failed } = useSyncExternalStore(notices.subscribe, notices.get);
  useEffect(() => void checkNotices().catch(() => {}), []);
  const [pk, error] = Object.entries(failed).find(([each]) => computers[each]) ?? [];
  const W = WORDS[allowed ?? "on"];
  const system = allowed === "blocked" || allowed === "hidden";
  return (
    <Row
      label={W.label}
      line={allowed === null ? "Checking…" : pk && !system ? undefined : W.line}
      error={pk && !system ? `Couldn't turn them on for ${computers[pk]} · ${error}` : null}
      icon={<View style={st.tile}><Bell width={20} height={20} color={color.quietForeground} /></View>}
    >
      {system ? <DialogButton title="Open Settings" variant="soft" size="sm" onPress={() => void Linking.openSettings()} />
        : allowed === "unasked" ? <DialogButton title="Allow" variant="soft" size="sm" onPress={allowNotices} />
        : pk ? <DialogButton title="Try again" variant="soft" size="sm" onPress={retryNotices} /> : null}
    </Row>
  );
}
