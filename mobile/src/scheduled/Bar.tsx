// The slim bar under a chat's title, the desktop's (scheduled/bar.tsx): over a schedule's chat, when it runs with Run
// now, Pause or Resume and Edit; over the chat that sets one up, the way to Scheduled.
import { StackActions, useIsFocused, useNavigation } from "@react-navigation/native";
import { useEffect, useLayoutEffect, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text, useWindowDimensions } from "react-native";
import { barLine, SCHEDULE_WORDS as W } from "../../../app/shared/scheduled";
import { DotsHorizontal } from "../../../app/ui/src/icons";
import { choose } from "../ask";
import { DialogButton } from "../Button";
import { Glass } from "../Glass";
import { haptic } from "../haptics";
import { say } from "../lists/actions";
import { computers } from "../mac/mac";
import { color, space, text, touch } from "../theme";
import { Mark } from "./parts";
import { useScheduled } from "./store";

type Place = { mac: string; /** Where the title's bar ends. */ top: number; /** The room it takes there, 0 once it's gone. */ onHeight: (height: number) => void };
type Action = { title: string; off?: boolean; run: () => void };

export function ScheduleBar({ id, ...place }: Place & { id: string }) {
  const row = useSyncExternalStore(computers.subscribe, () => computers.get()[place.mac]?.rows.find((each) => each.id === id));
  if (row?.schedule) return <RunBar id={row.schedule} {...place} />;
  return row?.scheduling ? <SetupBar {...place} /> : null;
}

function RunBar({ id, ...place }: Place & { id: string }) {
  const navigation = useNavigation();
  const front = useIsFocused();
  const { schedules, failed, kept, ready } = useScheduled(place.mac);
  // The bar has no room for why a change was refused: the note over the chat says it.
  useEffect(() => {
    if (front && failed) (say(W.failed(failed), true), kept.dismiss());
  }, [front, failed, kept]);
  const schedule = schedules?.find((each) => each.id === id);
  if (!schedule) return null;
  return (
    <Bar
      {...place}
      paused={!schedule.on || schedule.archived}
      line={barLine(schedule)}
      actions={[
        { title: W.runNow, off: !ready, run: () => kept.run(id) },
        { title: schedule.on ? W.pause : W.resume, run: () => kept.setOn(id, !schedule.on) },
        { title: W.editItem, run: () => navigation.dispatch(StackActions.push("scheduled", { id, mac: place.mac })) },
      ]}
    />
  );
}

function SetupBar(place: Place) {
  const navigation = useNavigation();
  return <Bar {...place} line={W.setupLine} actions={[{ title: W.open, run: () => navigation.dispatch(StackActions.push("scheduled", { mac: place.mac })) }]} />;
}

function Bar({ top, onHeight, paused, line, actions }: Omit<Place, "mac"> & { paused?: boolean; line: string; actions: Action[] }) {
  const { width, fontScale } = useWindowDimensions();
  const height = Math.max(touch, Math.ceil((text.sm.lineHeight ?? text.sm.fontSize) * fontScale) + space(4));
  // Before the paint, so the rows make room as it comes.
  useLayoutEffect(() => {
    onHeight(height + space(2));
    return () => onHeight(0);
  }, [height, onHeight]);
  // The screen's width in words of the usual size: what doesn't fit beside the line goes in the menu.
  const room = width / fontScale;
  const shown = room < 220 ? 0 : room < 360 ? 1 : actions.length;
  const rest = actions.slice(shown);
  const more = () => void choose(undefined, rest.map((each) => each.title), { disabledButtonIndices: rest.flatMap((each, at) => (each.off ? [at] : [])) }).then((at) => at !== null && rest[at]?.run());
  return (
    <Glass style={[s.bar, { top, height }]}>
      <Mark kind={paused ? "paused" : "next"} />
      <Text style={s.line} numberOfLines={1}>{line}</Text>
      {actions.slice(0, shown).map((each, at) => <DialogButton key={at} title={each.title} size="sm" variant={at ? "ghost" : "soft"} disabled={each.off} onPress={each.run} />)}
      {rest.length ? (
        <Pressable accessibilityRole="button" accessibilityLabel={W.more} onPress={() => (haptic.soft(), more())} style={({ pressed }) => [s.more, pressed && { opacity: 0.6 }]}>
          <DotsHorizontal width={20} height={20} color={color.foreground} />
        </Pressable>
      ) : null}
    </Glass>
  );
}

const s = StyleSheet.create({
  bar: { position: "absolute", left: space(4), right: space(4), flexDirection: "row", alignItems: "center", gap: space(1), paddingLeft: space(3), paddingRight: space(2), borderRadius: 999 },
  line: { ...text.label, flex: 1, minWidth: 0, marginHorizontal: space(1), color: color.mutedForeground },
  more: { width: touch, height: touch, alignItems: "center", justifyContent: "center" },
});
