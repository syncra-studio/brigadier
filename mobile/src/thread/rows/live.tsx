// A turn's work on screen, and the pictures its agent looked at, after the desktop's components/thread/live-card.tsx and image.tsx.
import { useContext, useEffect } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { Item, Turn } from "../../../../app/shared/thread";
import { isLive } from "../../../../app/shared/lines";
import { LIVE_WORDS, stepTitle, type Surface, type Used, usedNames } from "../../../../app/shared/live-work";
import { cardFix, useHeld, useSeenWords } from "../../../../app/shared/thread-rows";
import { IMAGE_WORDS } from "../../../../app/shared/words";
import { Cursor, Globe, Phone } from "../../../../app/ui/src/icons";
import { Images } from "../../../../app/ui/src/icons/browser";
import { sheet } from "../../sheets/open";
import { color, radius, space } from "../../theme";
import { FindMarks } from "../Find";
import { type Picture, ThreadImage } from "../Image";
import { useThreadSession } from "../session-context";
import { type IconType, RowIcon, s, StepIcon, Toggle, useKept, Words } from "./parts";
import { ToolFixLine } from "./tool";

export const SURFACE_ICONS: Record<Surface, IconType> = { browser: Globe, computer: Cursor, sim: Phone };

/**
 * A turn's one row for its work in the browser, an app or a simulator: the step as it goes, then what was done, as
 * one line. A tap opens the agent's tab while it's there.
 */
export function LiveRow({ used, turn }: { used: Used; turn: Turn | undefined }) {
  const { id, session } = useThreadSession();
  const live = isLive(turn);
  const newest = used.steps.at(-1)!;
  const surface = newest.uses!.surface;
  const moves = live && used.now;
  const step = moves ? newest : (used.steps.findLast((each) => each.progress === "done") ?? newest);
  const names = usedNames(used.steps);
  const said = useHeld({ title: stepTitle(step, moves), moves }, (words) => (live ? words.title : undefined));
  const under = !live && newest.progress === "cancelled" ? LIVE_WORDS.stopped(names) : names;
  const stuck = live ? cardFix(newest) : null;
  const tab = !stuck && surface === "browser" ? session?.tabs?.open.findLast((each) => each.kind === "browser" && each.driver === id) : undefined;
  return (
    <Pressable
      // Its fix's button is read on its own.
      accessible={!stuck}
      accessibilityRole={tab ? "button" : undefined}
      accessibilityLabel={`${said.title}. ${tab ? LIVE_WORDS.openTab : under}`}
      disabled={!tab}
      onPress={() => id && tab && sheet.set({ id, kind: "screen", tab: tab.id })}
      style={({ pressed }) => [live ? st.card : s.line, pressed && { opacity: 0.6 }]}
    >
      {!live ? (
        <>
          <StepIcon icon={SURFACE_ICONS[surface]} />
          <Words verb={said.title} object={`· ${under}`} />
        </>
      ) : (
        <>
          <View style={st.shot}><RowIcon icon={SURFACE_ICONS[surface]} /></View>
          <View style={s.shrink}>
            <Words verb={said.title} live={said.moves} />
            <Text style={s.small} numberOfLines={1}>{under}</Text>
            {stuck ? <ToolFixLine fix={stuck} command={newest.command ?? newest.input} /> : null}
          </View>
        </>
      )}
    </Pressable>
  );
}

/** Pictures the agent looked at, one after another: "Viewed 3 images" over a strip of them, whole and small. Folded, and none fetched, until it's opened; one that can't load says so. */
export function SeenRow({ keep, members }: { keep: string; members: readonly Item[] }) {
  const { words, live, seen } = useSeenWords(members);
  const [open, setOpen] = useKept(`${keep}:seen`);
  // A step of find to one of its pictures opens it.
  const marks = useContext(FindMarks);
  const opens = marks?.opens && members.some((step) => step.id === marks.item) ? marks.at : undefined;
  useEffect(() => void (opens && setOpen(true)), [opens]);
  const pictures = seen.flatMap((step): Picture[] => (step.picture ? [{ attachment: step.picture, label: step.input }] : []));
  return (
    <View>
      <Toggle open={open} label={words} empty={!seen.length} onPress={() => setOpen(!open)}>
        <StepIcon icon={Images} />
        <Words verb={words} live={live} />
      </Toggle>
      {open && seen.length > 0 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={st.strip} contentContainerStyle={{ gap: space(2) }}>
          {pictures.map((picture) => (
            <ThreadImage key={picture.attachment} {...picture} set={pictures} style={st.seen} whole fit />
          ))}
          {pictures.length < seen.length && <Text style={s.small}>{IMAGE_WORDS.missing}</Text>}
        </ScrollView>
      )}
    </View>
  );
}

const st = StyleSheet.create({
  card: { flexDirection: "row", alignItems: "center", alignSelf: "flex-start", maxWidth: "100%", gap: space(3), padding: space(2), paddingRight: space(3), borderRadius: radius.surface, borderWidth: 1, borderColor: color.border, backgroundColor: color.codeCard },
  shot: { width: space(14), height: space(9), alignItems: "center", justifyContent: "center", overflow: "hidden", borderRadius: radius.control },
  strip: { height: space(20), marginLeft: space(2), marginTop: space(2), borderLeftWidth: 1, borderLeftColor: color.divider, paddingLeft: space(3.75) },
  seen: { height: space(20), aspectRatio: 1, borderRadius: radius.control },
});
