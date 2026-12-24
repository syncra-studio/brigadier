// The front computer's favorites in the drawer, the desktop's tiles (app/ui/src/sidebar/pins.tsx) made for touch: a tap
// opens one, a hold lifts it to drag it to its new place, or let go where it was offers to remove it. Those the phone has
// no page for (`placeOf` below) are left out here, and keep their place in the order sent.
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AppState, Image, Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Reanimated, { runOnJS, type SharedValue, useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import type { DrawerContentComponentProps } from "@react-navigation/drawer";
import { StackActions } from "@react-navigation/native";
import { localUrl } from "../../../app/shared/browser";
import { UNTITLED_NOTE } from "../../../app/shared/notes";
import { appPageInfo, type Pin, PIN_WORDS, pinBook } from "../../../app/shared/pins";
import { pastedRef } from "../../../app/shared/prs";
import { failure } from "../../../app/shared/session/run";
import { Clock, Compare, Dock, Document, FileDocument, Globe, Grid, PlayCircle, RobotHead, StickyNote } from "../../../app/ui/src/icons";
import { choose } from "../ask";
import { forMac } from "../compose/state";
import { haptic } from "../haptics";
import { focus } from "../link";
import { say } from "../lists/actions";
import { activeSpace } from "../lists/ground";
import { liveIcon } from "../lists/LiveFolders";
import { ProjectBadge, SidebarMark } from "../lists/rows";
import { notesAsk } from "../lists/Sessions";
import { editFolder, foldLive } from "../lists/spaces";
import { openPr } from "../prs/open";
import { scheduledPage } from "../scheduled/open";
import { sheet } from "../sheets/open";
import { destination, openTerminal } from "../sheets/Tabs";
import { readView } from "../site/read";
import { color } from "../theme";
import { computers, type Listed, openThread } from "./mac";

/** Each computer's favorites, in the queue the desktop keeps its own in. */
const books = new Map<string, ReturnType<typeof pinBook>>();
function bookOf(pk: string) {
  let book = books.get(pk);
  if (!book) {
    const run = (args: string[], answer: (reply: any) => void) => void forMac(pk).run(args).then(answer, () => answer({ ok: false, error: "closed" }));
    books.set(pk, (book = pinBook([], run, { failed: (reply) => say(PIN_WORDS.failed(failure(reply as any))) })));
  }
  return book;
}

type Navigation = DrawerContentComponentProps["navigation"];
type Place = { label: string; icon: ReactNode; row?: Listed; open: () => void };
const TABS = { terminal: Dock, file: Document, review: Compare, attachment: FileDocument, background: Clock, actions: PlayCircle, mockups: Grid, workers: RobotHead, subagents: RobotHead } as const;
const ICON = "size-5 ";

/**
 * How the phone shows and opens favorite `pin` of computer `pk`; null leaves it out: it's gone or can't be seen here, or
 * the phone has no page for it (Extensions, simulators, Home's tabs and the computer's own local pages).
 */
function placeOf(pin: Pin, pk: string, navigation: Navigation): Place | null {
  const held = computers.get()[pk];
  if (!held) return null;
  const chat = (id: string, title: string) => {
    openThread(id, pk);
    navigation.dispatch(StackActions.push("thread", { id, title, mac: pk }));
  };
  const rowOf = (id: string) => {
    const row = held.rows.find((each) => each.id === id);
    return row && ({ ...row, mac: pk } as Listed);
  };
  if (pin.kind === "page" && pin.page === "scheduled") return { label: appPageInfo(pin.page).label, icon: <Clock className={`${ICON}text-group-teal`} />, open: () => (focus(pk), scheduledPage.set(true)) };
  if (pin.kind === "page") return pin.page === "notes" ? { label: appPageInfo(pin.page).label, icon: <StickyNote className={`${ICON}text-group-yellow`} />, open: () => (focus(pk), notesAsk.set(true)) } : null;
  if (pin.kind === "note") {
    if (pin.project && !held.projects.some((each) => each.id === pin.project)) return null;
    const icon = pin.emoji ? <Text style={st.emoji} maxFontSizeMultiplier={1}>{pin.emoji}</Text> : <StickyNote className={`${ICON}text-group-yellow`} />;
    return { label: pin.label || UNTITLED_NOTE, icon, open: () => (focus(pk), notesAsk.set({ project: pin.project, note: pin.note })) };
  }
  if (pin.kind === "web") {
    if (localUrl(pin.url)) return null;
    const ref = pastedRef(pin.url);
    return { label: pin.label || pin.url, icon: pin.icon ? <Image source={{ uri: pin.icon }} style={st.favicon} /> : <Globe className={`${ICON}text-group-grey`} />, open: () => (ref ? openPr(pk, ref) : void Linking.openURL(pin.url)) };
  }
  if (pin.kind === "session") {
    const row = rowOf(pin.session);
    if (!row) return null;
    const project = held.projects.find((each) => each.id === row.project);
    return { label: row.title || pin.label, icon: <ProjectBadge project={project && { ...project, mac: pk }} />, row, open: () => chat(row.id, row.title) };
  }
  if (pin.kind === "tab") {
    const row = pin.owner ? rowOf(pin.owner) : undefined;
    const Icon = TABS[pin.tabKind as keyof typeof TABS];
    if (!row || !Icon) return null;
    return { label: pin.label, icon: <Icon className={`${ICON}text-group-blue`} />, open: () => (chat(row.id, row.title), openTab(pin, pk)) };
  }
  if (pin.kind === "folder") {
    const folder = held.folders.find((each) => each.id === pin.folder && each.live);
    if (!folder?.live) return null;
    const open = () => {
      activeSpace.set(`${pk}:${folder.space}`);
      foldLive(`${pk}:${folder.id}`, true);
      for (let at = held.folders.find((each) => each.id === folder.parent); at; at = held.folders.find((each) => each.id === at!.parent)) if (!at.open) void editFolder(pk, at.id, { open: true });
      navigation.closeDrawer();
    };
    return { label: folder.name || pin.label, icon: liveIcon(folder.live.kind), open };
  }
  return null;
}

/** A chat's favorite tab, over its chat, as a tap in its Tabs opens it. A terminal reopened since is found by its target; one that's gone leaves its Tabs. */
function openTab(pin: Extract<Pin, { kind: "tab" }>, pk: string) {
  const id = pin.owner;
  const to = destination(id, { id: pin.tab, kind: pin.tabKind, target: pin.target });
  if (to && typeof to === "object") return sheet.set({ ...to, id });
  sheet.set({ id, kind: "tabs" });
  const asked = sheet.get();
  void readView(["tabs", id], pk).then(({ tabs }) => {
    if (sheet.get() !== asked || !Array.isArray(tabs)) return;
    const open = tabs.find((each) => each.id === pin.tab) ?? tabs.find((each) => each.kind === pin.tabKind && each.target === pin.target);
    if (open) openTerminal(id, { id: open.id, name: pin.label, fromTabs: true });
  });
}

const COLUMNS = 4;
const TALL = 86;
const SPRING = { damping: 26, stiffness: 320 };

export function Favorites({ pk, of, width, open, navigation }: { pk: string; of?: string; width: number; open: boolean; navigation: Navigation }) {
  const book = bookOf(pk);
  const all = useSyncExternalStore(book.subscribe, book.get);
  useSyncExternalStore(computers.subscribe, () => computers.get()[pk]);
  // The desktop reads its own on focus: here, as the drawer opens or the app comes back to it.
  useEffect(() => {
    if (!open) return;
    const read = () => book.idle() && book.read();
    read();
    const app = AppState.addEventListener("change", (state) => state === "active" && read());
    return () => app.remove();
  }, [open, book]);

  /** The order under the finger, till it's let go. */
  const [dragged, setDragged] = useState<string[] | null>(null);
  const places = new Map(all.flatMap((pin) => ((place) => (place ? [[pin.id, place] as const] : []))(placeOf(pin, pk, navigation))));
  const shown = [...places.keys()];
  const ids = dragged ? [...dragged.filter((id) => places.has(id)), ...shown.filter((id) => !dragged.includes(id))] : shown;
  const now = useRef(ids);
  now.current = ids;
  const label = (id: string) => places.get(id)?.label;
  const labelOf = useRef(label);
  labelOf.current = label;

  const move = useCallback((id: string, to: number) => {
    haptic.select();
    const rest = now.current.filter((each) => each !== id);
    setDragged([...rest.slice(0, to), id, ...rest.slice(to)]);
  }, []);
  /** Sends the order shown, each favorite the phone doesn't show kept in its place. */
  const settle = useCallback(() => {
    const next = [...now.current];
    setDragged(null);
    const here = new Set(next);
    const was = book.get().map((pin) => pin.id);
    const order = was.map((id) => (here.has(id) ? next.shift()! : id));
    if (order.some((id, i) => id !== was[i])) book.order(order);
  }, [book]);
  const offer = useCallback((id: string) => {
    void choose(labelOf.current(id), [PIN_WORDS.unpin]).then((at) => at === 0 && book.unpin(id));
  }, [book]);

  if (!ids.length) return null;
  return (
    <View>
      <Text accessibilityRole="header" style={st.title} numberOfLines={1}>{of ? `${PIN_WORDS.listLabel} · ${of}` : PIN_WORDS.listLabel}</Text>
      <View style={{ height: Math.ceil(ids.length / COLUMNS) * TALL }}>
        {/* Drawn in one steady order, each moved to its slot: a drag never remounts the tile under the finger. */}
        {[...ids].sort().map((id) => (
          <Tile
            key={id} id={id} place={places.get(id)!} slot={ids.indexOf(id)} count={ids.length} wide={width / COLUMNS}
            onMove={move} onDrop={settle} onHold={offer}
          />
        ))}
      </View>
    </View>
  );
}

function Tile({ id, place, slot, count, wide, onMove, onDrop, onHold }: { id: string; place: Place; slot: number; count: number; wide: number; onMove: (id: string, to: number) => void; onDrop: () => void; onHold: (id: string) => void }) {
  const x = useSharedValue((slot % COLUMNS) * wide);
  const y = useSharedValue(Math.floor(slot / COLUMNS) * TALL);
  const from = useSharedValue({ x: 0, y: 0 });
  const held = useSharedValue(false);
  /** The slot it's in, or over while it's dragged. */
  const at = useSharedValue(slot);
  const last = useSharedValue(count - 1);
  useEffect(() => {
    last.value = count - 1;
    if (held.value) return;
    at.value = slot;
    rest(x, y, slot, wide);
  }, [slot, count, wide]);
  // The hold that lifted it isn't also a tap.
  const lifted = useRef(false);
  const lift = useCallback(() => ((lifted.current = true), haptic.light()), []);
  const gesture = useMemo(
    () =>
      Gesture.Pan()
        .activateAfterLongPress(350)
        .onStart(() => {
          held.value = true;
          from.value = { x: x.value, y: y.value };
          runOnJS(lift)();
        })
        .onUpdate((event) => {
          x.value = from.value.x + event.translationX;
          y.value = from.value.y + event.translationY;
          const column = Math.max(0, Math.min(COLUMNS - 1, Math.round(x.value / wide)));
          const to = Math.max(0, Math.min(last.value, Math.max(0, Math.round(y.value / TALL)) * COLUMNS + column));
          if (to === at.value) return;
          at.value = to;
          runOnJS(onMove)(id, to);
        })
        .onFinalize((event, done) => {
          if (!held.value) return;
          held.value = false;
          rest(x, y, at.value, wide);
          runOnJS(onDrop)();
          if (done && Math.abs(event.translationX) < 10 && Math.abs(event.translationY) < 10) runOnJS(onHold)(id);
        }),
    [id, wide, onMove, onDrop, onHold, lift],
  );
  const style = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }, { translateY: y.value }, { scale: withSpring(held.value ? 1.1 : 1, SPRING) }], zIndex: held.value ? 1 : 0 }));
  const step = (to: number) => (onMove(id, to), requestAnimationFrame(onDrop));
  return (
    <GestureDetector gesture={gesture}>
      <Reanimated.View style={[st.slot, { width: wide }, style]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={place.label}
          accessibilityActions={[...(slot > 0 ? [{ name: "earlier", label: "Move earlier" }] : []), ...(slot < count - 1 ? [{ name: "later", label: "Move later" }] : []), { name: "remove", label: PIN_WORDS.unpin }]}
          onAccessibilityAction={({ nativeEvent: { actionName } }) => (actionName === "remove" ? onHold(id) : step(slot + (actionName === "later" ? 1 : -1)))}
          onPressIn={() => (lifted.current = false)}
          onPress={() => lifted.current || (haptic.soft(), place.open())}
          style={st.tile}
        >
          {({ pressed }) => (
            <>
              <View style={[st.round, pressed && { backgroundColor: color.fill }]}>
                {place.icon}
                {place.row && ["working", "needs", "amber"].includes(place.row.mark ?? "") ? <View style={st.mark}><SidebarMark row={place.row} label="" /></View> : null}
              </View>
              {/* Fixed under Larger Text, as the dock's below; the tile keeps its spoken name. */}
              <Text style={st.label} numberOfLines={1} maxFontSizeMultiplier={1}>{place.label}</Text>
            </>
          )}
        </Pressable>
      </Reanimated.View>
    </GestureDetector>
  );
}

/** Springs a tile to its slot. */
function rest(x: SharedValue<number>, y: SharedValue<number>, slot: number, wide: number) {
  "worklet";
  x.value = withSpring((slot % COLUMNS) * wide, SPRING);
  y.value = withSpring(Math.floor(slot / COLUMNS) * TALL, SPRING);
}

const st = StyleSheet.create({
  title: { fontSize: 13, fontWeight: "600", color: color.mutedForeground, paddingLeft: 6, paddingTop: 6, paddingBottom: 8 },
  slot: { position: "absolute", top: 0, left: 0, height: TALL },
  tile: { alignItems: "center", gap: 6, paddingHorizontal: 2 },
  round: { width: 52, height: 52, borderRadius: 16, alignItems: "center", justifyContent: "center", backgroundColor: color.fillSubtle },
  mark: { position: "absolute", top: 2, right: 2 },
  favicon: { width: 22, height: 22, borderRadius: 4 },
  emoji: { fontSize: 20 },
  label: { fontSize: 12, color: color.mutedForeground },
});
