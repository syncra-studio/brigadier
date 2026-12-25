// A turn's work on screen, and the pictures its agent looked at, after the desktop's components/thread/live-card.tsx and image.tsx.
import { useEffect, useState } from "react";
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { Item, Turn } from "../../../../app/shared/thread";
import { isLive } from "../../../../app/shared/lines";
import { LIVE_WORDS, stepTitle, type Surface, type Used, usedNames } from "../../../../app/shared/live-work";
import { useHeld, useSeenWords } from "../../../../app/shared/thread-rows";
import { Cursor, Globe, Phone } from "../../../../app/ui/src/icons";
import { Images } from "../../../../app/ui/src/icons/browser";
import { sheet } from "../../sheets/open";
import { color, radius, space } from "../../theme";
import { type Picture, ThreadImage, usePicture } from "../Image";
import { useThreadSession } from "../session-context";
import { type IconType, RowIcon, s, StepIcon, Toggle, useKept, Words } from "./parts";

export const SURFACE_ICONS: Record<Surface, IconType> = { browser: Globe, computer: Cursor, sim: Phone };

/**
 * A turn's one row for its work in the browser, an app or a simulator: the step as it goes, then what was done, with its
 * last picture, or as one line where it has none. A tap opens the agent's tab while it's there.
 */
export function LiveRow({ item, used, turn }: { item: Extract<Item, { kind: "live" }>; used: Used; turn: Turn | undefined }) {
  const { id, session } = useThreadSession();
  const live = isLive(turn);
  const newest = used.steps.at(-1)!;
  const surface = newest.uses!.surface;
  const moves = live && used.now;
  const step = moves ? newest : (used.steps.findLast((each) => each.progress === "done") ?? newest);
  const names = usedNames(used.steps);
  const said = useHeld({ title: stepTitle(step, moves), moves }, (words) => (live ? words.title : undefined));
  const under = !live && newest.progress === "cancelled" ? LIVE_WORDS.stopped(names) : names;
  const shot = usePicture({ attachment: item.picture, rev: String(turn?.endedAt ?? ""), label: "" });
  const line = !live && (surface === "sim" || shot.failed);
  const tab = surface === "browser" ? session?.tabs?.open.findLast((each) => each.kind === "browser" && each.driver === id) : undefined;
  return (
    <Pressable
      accessibilityRole={tab ? "button" : undefined}
      accessibilityLabel={`${said.title}. ${tab ? LIVE_WORDS.openTab : under}`}
      disabled={!tab}
      onPress={() => id && tab && sheet.set({ id, kind: "screen", tab: tab.id })}
      style={({ pressed }) => [line ? s.line : st.card, pressed && { opacity: 0.6 }]}
    >
      {line ? (
        <>
          <StepIcon icon={SURFACE_ICONS[surface]} />
          <Words verb={said.title} object={`· ${under}`} />
        </>
      ) : (
        <>
          <View style={st.shot}>{live ? <RowIcon icon={SURFACE_ICONS[surface]} /> : shot.uri && <Image source={{ uri: shot.uri }} style={st.fill} resizeMode="cover" />}</View>
          <View style={s.shrink}>
            <Words verb={said.title} live={said.moves} />
            <Text style={s.small} numberOfLines={1}>{under}</Text>
          </View>
        </>
      )}
    </Pressable>
  );
}

/** Pictures the agent looked at, one after another: "Viewed 3 images" over a strip of them, whole and small; one that's gone is only counted. */
export function SeenRow({ keep, members }: { keep: string; members: readonly Item[] }) {
  const { words, live, seen } = useSeenWords(members);
  const [open, setOpen] = useKept(`${keep}:seen`, true);
  const [gone, setGone] = useState<readonly string[]>([]);
  const pictures = seen.flatMap((step): Picture[] => (step.picture && !gone.includes(step.picture) ? [{ attachment: step.picture, label: step.input }] : []));
  return (
    <View>
      <Toggle open={open} label={words} empty={!pictures.length} onPress={() => setOpen(!open)}>
        <StepIcon icon={Images} />
        <Words verb={words} live={live} />
      </Toggle>
      {open && pictures.length > 0 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={st.strip} contentContainerStyle={{ gap: space(2) }}>
          {pictures.map((picture) => (
            <Seen key={picture.attachment} picture={picture} set={pictures} onGone={() => setGone((was) => [...was, picture.attachment])} />
          ))}
        </ScrollView>
      )}
    </View>
  );
}

function Seen({ picture, set, onGone }: { picture: Picture; set: readonly Picture[]; onGone: () => void }) {
  const { failed } = usePicture(picture);
  useEffect(() => {
    if (failed) onGone();
  }, [failed]);
  return <ThreadImage {...picture} set={set} style={st.seen} whole fit />;
}

const st = StyleSheet.create({
  card: { flexDirection: "row", alignItems: "center", alignSelf: "flex-start", maxWidth: "100%", gap: space(3), padding: space(2), paddingRight: space(3), borderRadius: radius.surface, borderWidth: 1, borderColor: color.border, backgroundColor: color.codeCard },
  shot: { width: space(14), height: space(9), alignItems: "center", justifyContent: "center", overflow: "hidden", borderRadius: radius.control },
  fill: { width: "100%", height: "100%" },
  strip: { height: space(20), marginLeft: space(2), marginTop: space(2), borderLeftWidth: 1, borderLeftColor: color.divider, paddingLeft: space(3.75) },
  seen: { height: space(20), aspectRatio: 1, borderRadius: radius.control },
});
