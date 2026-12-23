// The composer's + [D76]: a round button opening a sheet, as phone chat apps have it. On top what can be attached
// (the newest photos, Photos, Files, Paste, This computer's folders); under them the message's options (its permission
// level, Overnight, the worker it goes to); then the `/` menu's kinds and chats, each a page of its own with a way back. What a pick opens
// (a picker, a sheet) opens once this sheet has slid away: iOS shows one at a time.
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import * as MediaLibrary from "expo-media-library/legacy";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, Animated, Easing, Image, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { baseName } from "../../../app/shared/files";
import { KIND_HEADINGS } from "../../../app/shared/menus";
import { COMPOSER_WORDS, NIGHT_WORDS } from "../../../app/shared/session/composer";
import { Chat, Copy, Desktop, Moon, Paperclip, Plus } from "../../../app/ui/src/icons";
import { Camera } from "../../../app/ui/src/icons/browser";
import { ImageSquare } from "../../../app/ui/src/icons/tab";
import { WorkerGlyph } from "../../../app/ui/src/icons/worker-glyphs";
import { Switch } from "../kit";
import { LevelList, type LevelState } from "../powers/Level";
import { SheetBar } from "../settings/parts";
import { MacFiles } from "../sheets/Files";
import { Card, chevron, icon, ListRow } from "../sheets/group";
import { glass } from "../Glass";
import { haptic } from "../haptics";
import { BAR, Native, st as sheet, useReduceTransparency } from "../sheets/Sheet";
import { color, space, touch } from "../theme";
import { CommandSymbol } from "./KindIcons";
import { type Command, type Mention, tools } from "./Menus";
import { ChatList, CommandList } from "./PlusLists";
import { Skeleton } from "../Loader";
import type { Picked } from "./state";

const KINDS = ["command", "tool", "skill", "mcp", "prompt"] as const;
type Page = { kind: "main" | "level" | "chats" | (typeof KINDS)[number] } | { kind: "mac"; path: string };
/** A page in the sheet's stack and where it sits across. */
type Layer = { page: Page; x: Animated.Value; key: number };

/** The round + in the composer's row, filled as the mic beside it. */
export function PlusButton({ onPress }: { onPress: () => void }) {
  // Its composer's photos are read as it shows, so the sheet's strip is there when it opens [D65].
  useEffect(() => void readRecent(false), []);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={COMPOSER_WORDS.add} onPress={() => (haptic.light(), onPress())} hitSlop={(touch - 36) / 2} style={({ pressed }) => [st.plus, pressed && { opacity: 0.7 }]}>
      <Plus width={20} height={20} color={color.foreground} />
    </Pressable>
  );
}

/**
 * `level`, `night`, `to`: the options this composer has (none in a worker's own tab); `listed`, `chats` with `onCommand`,
 * `onChat`: the `/` menu's and the recent chats (none on a new chat's page); `mac`: the session This computer's picks go
 * to. As tall as its main page; a page pushed in it slides in from the right over the one before, as iOS's navigation
 * does, the sheet keeping its height; its bar floats over it, ‹ and ✕ round buttons [D81 D86].
 */
export function PlusSheet(props: {
  onClose: () => void;
  onCamera?: () => void;
  onPhotos: () => void;
  /** One of the recent photos in the strip on top, as Claude's app has it [D84]. */
  onPhoto: (picked: Picked) => void;
  onFiles: () => void;
  onPaste?: () => void;
  mac?: string;
  level?: LevelState | null;
  night?: { on: boolean; disabled?: boolean; toggle: () => void } | null;
  to?: { id: string; name: string; busy: boolean; clear: () => void } | null;
  listed?: Command[] | null;
  chats?: readonly Mention[] | null;
  onCommand?: (command: Command) => void;
  onChat?: (chat: Mention) => void;
}) {
  const { level, night, to, onCommand, onChat, mac } = props;
  const { width, height } = useWindowDimensions();
  // iOS 26's glass sheet, as phone chat apps' are; the palette's fill only where there's no glass [D4 D103].
  const reduce = useReduceTransparency();
  const glassy = glass && !reduce;
  // The main page's own height, so the sheet rests as tall as its rows, none cut off [D85].
  const [rest, setRest] = useState<number>();
  // What a pick does once the sheet has gone; ✕ shuts it with nothing to do.
  const [shut, setShut] = useState(false);
  const then = useRef<(() => void) | null>(null);
  const after = (run: () => void) => ((then.current = run), setShut(true));
  // Each page moves on its own value, so none jumps as another comes or goes [D86].
  const [stack, setStack] = useState<Layer[]>(() => [{ page: { kind: "main" }, x: new Animated.Value(0), key: 0 }]);
  const keys = useRef(1);
  const moving = useRef(false);
  // The page sliding off as it's popped: the bar names the one under it from the start, as iOS's does.
  const [leaving, setLeaving] = useState<number>();
  const slide = (x: Animated.Value, to: number) => Animated.timing(x, { toValue: to, duration: 320, easing: Easing.out(Easing.cubic), useNativeDriver: true });
  const push = (page: Page) => {
    if (moving.current) return;
    moving.current = true;
    setStack((now) => [...now, { page, x: new Animated.Value(width), key: keys.current++ }]);
  };
  // Once on screen (just off it, right), the pushed page and the one under it slide together.
  const entered = (layer: Layer, under: Layer) => Animated.parallel([slide(layer.x, 0), slide(under.x, -width * 0.3)]).start(() => (moving.current = false));
  const pop = () => {
    if (moving.current || stack.length < 2) return;
    moving.current = true;
    const [under, top] = stack.slice(-2) as [Layer, Layer];
    setLeaving(top.key);
    Animated.parallel([slide(top.x, width), slide(under.x, 0)]).start(() => ((moving.current = false), setStack((now) => now.slice(0, -1))));
  };
  const kinds = onCommand ? KINDS.map((kind) => ({ kind, of: [...tools(), ...(props.listed ?? [])].filter((command) => command.kind === kind && !command.from) })).filter((each) => each.of.length > 0) : [];
  const chats = onChat ? (props.chats ?? []) : [];
  const titleOf = (page: Page) => (page.kind === "main" ? "Add to message" : page.kind === "level" ? "Permission" : page.kind === "chats" ? "Chats" : page.kind === "mac" ? (page.path === "~" ? "This computer" : baseName(page.path)) : KIND_HEADINGS[page.kind]);
  const body = (page: Page) =>
    page.kind === "main" ? (
      <>
        <Recent onPick={(picked) => after(() => props.onPhoto(picked))} />
        <Card>
          {props.onCamera ? <ListRow icon={icon(Camera)} title="Take photo" onPress={() => after(props.onCamera!)} /> : null}
          <ListRow icon={icon(ImageSquare)} title="Photos" onPress={() => after(props.onPhotos)} />
          <ListRow icon={icon(Paperclip)} title="Files" onPress={() => after(props.onFiles)} />
          {props.onPaste ? <ListRow icon={icon(Copy)} title="Paste" onPress={() => after(props.onPaste!)} /> : null}
          {mac ? <ListRow icon={icon(Desktop)} title="This computer" end={chevron} onPress={() => push({ kind: "mac", path: "~" })} /> : null}
        </Card>
        {level?.levels.length || night || to ? (
          <Card>
            {level?.levels.length ? <ListRow icon={<level.shown.Icon width={17} height={17} color={level.tone} />} title="Permission" label={`Permission: ${level.shown.label}`} end={<Value words={level.shown.label} tone={level.value === "full" ? level.tone : undefined} />} onPress={() => push({ kind: "level" })} /> : null}
            {night ? <ListRow icon={icon(Moon, night.on ? color.tileViolet : color.mutedForeground)} title={NIGHT_WORDS.pill} end={<Switch label={NIGHT_WORDS.pill} on={night.on} disabled={night.disabled} onChange={night.toggle} />} /> : null}
            {to ? <ListRow icon={<WorkerGlyph id={to.id} />} title={`To ${to.name}`} label={`To ${to.name}: send to this chat instead`} disabled={to.busy} end={<Text style={st.link}>Send here instead</Text>} onPress={() => (to.clear(), setShut(true))} /> : null}
          </Card>
        ) : null}
        {level?.error ? <Text style={sheet.error}>{level.error}</Text> : null}
        {kinds.length > 0 || chats.length > 0 ? (
          <Card>
            {kinds.map(({ kind, of }) => <ListRow key={kind} icon={<CommandSymbol command={of[0]!} />} title={KIND_HEADINGS[kind]} end={<Value words={String(of.length)} />} onPress={() => push({ kind })} />)}
            {chats.length > 0 ? <ListRow icon={icon(Chat)} title="Chats" end={chevron} onPress={() => push({ kind: "chats" })} /> : null}
          </Card>
        ) : null}
        {/* Till the computer has said, its commands and chats are on their way, not none. */}
        {onCommand && (props.listed == null || (onChat && props.chats == null)) ? <Skeleton rows={2} words="Reading commands…" /> : null}
      </>
    ) : page.kind === "level" ? (
      level ? <LevelList level={level} onPick={pop} /> : null
    ) : page.kind === "chats" ? (
      <ChatList chats={chats} onPick={(chat) => after(() => onChat?.(chat))} />
    ) : page.kind === "mac" ? (
      mac ? <MacFiles id={mac} path={page.path} onPath={(path) => push({ kind: "mac", path })} onDone={() => setShut(true)} stacked /> : null
    ) : (
      <CommandList kind={page.kind} commands={kinds.find((each) => each.kind === page.kind)?.of ?? []} onPick={(command) => after(() => onCommand?.(command))} />
    );
  const shownAt = stack.length - (stack[stack.length - 1]!.key === leaving ? 2 : 1);
  const shown = stack[shownAt]!;
  return (
    <Native open={!shut} fade top={BAR} fill={glassy ? undefined : color.background} rest={rest} onClose={() => (props.onClose(), then.current?.())}>
      <View style={st.page}>
        {stack.map((layer, at) => (
          <Sliding
            key={layer.key}
            x={layer.x}
            top={at === stack.length - 1}
            glassy={glassy}
            onEntered={at > 0 ? () => entered(layer, stack[at - 1]!) : undefined}
            onTall={at === 0 ? (tall) => setRest(Math.min(Math.ceil(tall), height * 0.9)) : undefined}
          >
            {body(layer.page)}
          </Sliding>
        ))}
        <SheetBar title={titleOf(shown.page)} onBack={shownAt > 0 ? pop : undefined} onClose={() => setShut(true)} />
      </View>
      {/* Full access asks first, over this sheet. */}
      {level?.confirm}
    </Native>
  );
}

/** One page of the sheet, scrolling on its own; `onEntered` once it's on screen. On glass the one under fades as it slides off, else it's covered. */
function Sliding({ x, top, glassy, onEntered, onTall, children }: { x: Animated.Value; top: boolean; glassy: boolean; onEntered?: () => void; onTall?: (tall: number) => void; children: ReactNode }) {
  const { width } = useWindowDimensions();
  useEffect(() => onEntered?.(), []);
  return (
    <Animated.View accessibilityElementsHidden={!top} importantForAccessibility={top ? "auto" : "no-hide-descendants"} pointerEvents={top ? "auto" : "none"} style={[StyleSheet.absoluteFill, glassy ? { opacity: x.interpolate({ inputRange: [-width * 0.3, 0], outputRange: [0, 1], extrapolate: "clamp" }) } : st.layer, { transform: [{ translateX: x }] }]}>
      <ScrollView contentContainerStyle={st.column} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets onContentSizeChange={onTall && ((_, tall) => onTall(tall))}>
        {children}
      </ScrollView>
    </Animated.View>
  );
}

/** The newest photos, a row scrolled sideways; none (or no access to them) and it isn't there. iOS asks once. */
function Recent({ onPick }: { onPick: (picked: Picked) => void }) {
  const [shown, setShown] = useState(recent);
  const [busyId, setBusyId] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void readRecent(true).then((assets) => live && setShown(assets));
    return () => void (live = false);
  }, []);
  // Downloads iCloud-optimized photos when needed, shows an inline spinner, and reports failure instead of silently closing.
  const pick = (asset: MediaLibrary.Asset) => {
    if (busyId) return;
    haptic.light();
    setBusyId(asset.id);
    void MediaLibrary.getAssetInfoAsync(asset, { shouldDownloadFromNetwork: true })
      .then(async (info) => {
        if (!info.localUri) {
          Alert.alert("Couldn't load photo", "This photo is still in iCloud and couldn't be downloaded right now.");
          return;
        }
        const ext = asset.filename.split(".").pop()?.toLowerCase() ?? "";
        if (READABLE.includes(ext)) return onPick({ uri: info.localUri, name: asset.filename, mime: `image/${ext === "jpg" ? "jpeg" : ext}` });
        const saved = await (await ImageManipulator.manipulate(info.localUri).renderAsync()).saveAsync({ format: SaveFormat.JPEG, compress: 0.9 });
        onPick({ uri: saved.uri, name: `${asset.filename.replace(/\.[^.]*$/, "")}.jpg`, mime: "image/jpeg" });
      })
      .catch(() => Alert.alert("Couldn't load photo", "Try picking it from Photos instead."))
      .finally(() => setBusyId(null));
  };
  if (shown.length === 0) return null;
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={st.strip} contentContainerStyle={st.stripIn}>
      {shown.map((asset) => (
        <Pressable key={asset.id} accessibilityRole="button" accessibilityLabel={`Attach ${asset.filename}`} disabled={busyId !== null} onPress={() => pick(asset)} style={({ pressed }) => pressed && { opacity: 0.7 }}>
          <View style={st.thumb}>
            <Image source={{ uri: asset.uri }} style={[StyleSheet.absoluteFill, busyId === asset.id && { opacity: 0.5 }]} />
            {busyId === asset.id ? <View style={st.busy}><ActivityIndicator color={color.foreground} /></View> : null}
          </View>
        </Pressable>
      ))}
    </ScrollView>
  );
}

/** The kinds of picture the agents read as they are. */
const READABLE = ["jpg", "jpeg", "png", "gif", "webp"];
/** This many of the newest photos in the strip. */
const RECENT = 24;
/** The newest photos as last read, for the strip's first draw. */
let recent: MediaLibrary.Asset[] = [];
/** `ask`: iOS asks for the photos if it hasn't yet; else only an access already given reads them. A refusal: none. */
const readRecent = (ask: boolean) =>
  (ask ? MediaLibrary.requestPermissionsAsync(false) : MediaLibrary.getPermissionsAsync(false))
    .then(({ granted }) => (granted ? MediaLibrary.getAssetsAsync({ first: RECENT, mediaType: "photo", sortBy: [["creationTime", false]] }) : null))
    .then((page) => (recent = page?.assets ?? []), () => recent);

/** A row's value before its ›, grey (or its tone). */
const Value = ({ words, tone }: { words: string; tone?: string }) => (
  <View style={st.value}>
    <Text style={[st.valueText, tone !== undefined && { color: tone }]} numberOfLines={1}>{words}</Text>
    {chevron}
  </View>
);

const st = StyleSheet.create({
  plus: { width: 36, height: 36, borderRadius: 18, backgroundColor: color.fill, alignItems: "center", justifyContent: "center" },
  page: { flex: 1 },
  layer: { backgroundColor: color.background },
  // Under the floating bar (settings/parts.tsx SheetBar, 72 tall).
  column: { paddingTop: 80, paddingHorizontal: 16, paddingBottom: space(8), gap: space(5) },
  value: { flexDirection: "row", alignItems: "center", gap: space(2), maxWidth: 160 },
  valueText: { fontSize: 15, color: color.mutedForeground, flexShrink: 1 },
  link: { fontSize: 15, color: color.link },
  // Edge to edge past the column's 16, its first photo in line with the cards.
  strip: { marginHorizontal: -16 },
  stripIn: { paddingHorizontal: 16, gap: 8 },
  thumb: { width: 104, height: 104, borderRadius: 16, overflow: "hidden", backgroundColor: color.fill },
  busy: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
});
