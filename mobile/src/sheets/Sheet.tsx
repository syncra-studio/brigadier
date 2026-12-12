// A sheet over the thread: the desktop's dialog card (components/dialog.tsx, confirm-dialog.tsx) as iOS's own bottom
// sheet, laid out as Maps' and Find My's: its bold title and line from the left, ✕ level with the title, what it shows
// under them, its buttons full width at the end, the main one on top [phone-polish D29]. And a menu
// (components/menu.tsx) as a bottom sheet: the desktop's menu surface, its rows a finger tall. Both see-through over a
// blur, as the desktop's [D109].
import { BottomSheet, Button as UIButton, Group, Host, Mask, Rectangle, RNHostView, VStack, ZStack } from "@expo/ui/swift-ui";
import { buttonBorderShape, buttonStyle, controlSize, foregroundStyle, frame, labelStyle, presentationBackground, presentationDetents, presentationDragIndicator } from "@expo/ui/swift-ui/modifiers";
import { haptic } from "../haptics";
import { useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import { makeMutable, useAnimatedReaction, useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { isGlassEffectAPIAvailable, isLiquidGlassAvailable } from "expo-glass-effect";
import { type ComponentType, createContext, type ReactNode, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { store } from "../../../app/shared/store";
import { AccessibilityInfo, type HostInstance, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent, Pressable, ScrollView, type ScrollViewInstance, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import type { IconProps } from "../../../app/ui/src/icons";
import { DeskLabel } from "../desk";
import { color, opacity, radius, space, spacing, text, touch } from "../theme";

/**
 * iOS's own sheet (SwiftUI's, glass on iOS 26): a grabber, half or full height, dragged down to close. Closing waits
 * for its slide down before `onClose`, so what opens next isn't run over. `fit`: as tall as what it holds. `open`
 * false slides it down. An owner that keeps it (a confirm busy signing ignores onClose) gets it shown again.
 */
export function Native({ open = true, onClose, fit, fade, top = 24, fill, rest, start = "medium", children }: { open?: boolean; onClose: () => void; fit?: boolean; fade?: boolean; /** How far down its top fade ends: a bar's bottom, so nothing reads sharp under its title [D177]. */ top?: number; /** The desktop palette's solid fill, not glass [phone-polish D65]; none: iOS's glass [D103]. */ fill?: string; /** Its lower height, what it holds measured, instead of half [D85]. */ rest?: number; /** Initial detent when not `fit`. */ start?: "medium" | "large"; children: ReactNode }) {
  // iOS hides a half-height sheet that a confirm, picker or menu comes up over; at full height it stays behind. So the
  // sheet under one goes full first, and back once it has gone [D166].
  const under = useContext(Under);
  const wait = useRef(fit && open && !!under?.low.current);
  const [shown, setShown] = useState(open && !wait.current);
  // Only glass shows what is under it; a solid sheet hides nothing, so nothing waits on its slow close.
  useEffect(() => (shown && !fill ? (sheetsUp.set(sheetsUp.get() + 1), () => sheetsUp.set(sheetsUp.get() - 1)) : undefined), [shown, fill]);
  const [detent, setDetent] = useState<"medium" | "large">(start);
  const [over, setOver] = useState(0);
  const low = rest ? { height: rest } : "medium";
  // A light tap as a drag settles on the other detent; the selection the sheet is given back also reports, silently.
  const snap = (to: "medium" | "large") => to !== detent && (haptic.light(), setDetent(to));
  const lowNow = useRef(true);
  lowNow.current = !over && detent !== "large";
  // Let go a moment late, so a confirm right after a menu finds it still up.
  const me = useMemo(() => ({ low: lowNow, cover: () => (setOver((n) => n + 1), () => void setTimeout(() => setOver((n) => n - 1), 300)) }), []);
  const kept = useRef({ open, live: true });
  kept.current.open = open;
  useEffect(() => (fit && under && open ? under.cover() : undefined), [fit, under, open]);
  useEffect(() => {
    if (!wait.current) return setShown(open);
    const t = setTimeout(() => ((wait.current = false), setShown(open)), 350);
    return () => clearTimeout(t);
  }, [open]);
  const release = useSheetHold(shown);
  useEffect(() => () => void (kept.current.live = false), []);
  const dismissed = () => {
    try {
      onClose();
    } finally {
      release();
    }
    // Still here a moment later: the owner refused to close.
    setTimeout(() => kept.current.live && kept.current.open && setShown(true), 300);
  };
  const [bar, setBar] = useState<ReactNode>(null);
  const [wide, setWide] = useState<number | null>(null);
  const measure = fit ? (e: LayoutChangeEvent) => setWide(e.nativeEvent.layout.width) : undefined;
  const held = (
    <InSheet.Provider value>
      <BarSlot.Provider value={fade ? setBar : null}>
        {fit ? <SheetWidth.Provider value={wide}>{children}</SheetWidth.Provider> : <Under.Provider value={me}>{children}</Under.Provider>}
      </BarSlot.Provider>
    </InSheet.Provider>
  );
  return (
    <Host style={st.host} pointerEvents="none">
      <BottomSheet isPresented={shown} onIsPresentedChange={setShown} onDismiss={dismissed} fitToContents={fit}>
        <Group modifiers={[...(fit ? [] : [presentationDetents([low, "large"], { selection: over || detent === "large" ? "large" : low, onSelectionChange: (to) => over || snap(to === "large" ? "large" : "medium") })]), presentationDragIndicator("visible"), ...(fill ? [presentationBackground(fill)] : [])]}>
          {fade ? (
            // What scrolls fades out at the sheet's top and foot, on its glass [phone-polish D31].
            <ZStack alignment="top">
              <Mask>
                <RNHostView matchContents={fit ? { vertical: true } : false} onLayout={measure}>
                  <View style={fit ? undefined : { flex: 1 }}>{held}</View>
                </RNHostView>
                <Mask.Content>
                  <VStack spacing={0}>
                    <Edge down={false} height={top} />
                    <Rectangle modifiers={[foregroundStyle(color.foreground)]} />
                    <Edge down />
                  </VStack>
                </Mask.Content>
              </Mask>
              {bar ? <RNHostView matchContents={{ vertical: true }}><View style={{ height: BAR }}>{bar}</View></RNHostView> : null}
            </ZStack>
          ) : (
            <RNHostView matchContents={fit ? { vertical: true } : false} onLayout={measure}>
              <View style={fit ? undefined : { flex: 1 }}>{held}</View>
            </RNHostView>
          )}
        </Group>
      </BottomSheet>
    </Host>
  );
}

// How many sheets are up, and whether what reads it is inside one.
const sheetsUp = store(0);
let heldSheets = 0;
/**
 * How many sheets are up or sliding away, on the UI thread. iOS takes the keyboard down at once as one comes up and
 * brings it back as it goes, so the thread and composer under it hold where they are meanwhile (thread/Thread.tsx).
 */
export const sheetHeld = makeMutable(0);

/** The keyboard's current position, held while a sheet has focus. */
export function useHeldKeyboardStyle(lift: number) {
  const { height, progress } = useReanimatedKeyboardAnimation();
  const at = useSharedValue(0);
  useAnimatedReaction(
    () => sheetHeld.value === 0 ? height.value + progress.value * lift : null,
    (position) => { if (position !== null) at.value = position; },
  );
  return useAnimatedStyle(() => ({ transform: [{ translateY: at.value }] }));
}

function holdSheet() {
  sheetHeld.value = ++heldSheets;
  return () => { sheetHeld.value = --heldSheets; };
}

/** A system picker presents outside React's sheet tree. */
export async function withSheetHold<T>(show: () => Promise<T>): Promise<T> {
  const release = holdSheet();
  try {
    return await show();
  } finally {
    release();
  }
}

/** Hold the thread and composer from presentation until the sheet has dismissed. */
export function useSheetHold(shown = true) {
  const held = useRef<(() => void) | null>(null);
  const release = () => {
    held.current?.();
    held.current = null;
  };
  useLayoutEffect(() => { if (shown) held.current ??= holdSheet(); }, [shown]);
  useLayoutEffect(() => release, []);
  return release;
}

const InSheet = createContext(false);
/** The scroll view a sheet's rows sit in, for InView; a picker with its own scroll view provides its own. */
export const SheetScroll = createContext<{ current: ScrollViewInstance | null } | null>(null);

/** A row the sheet opens scrolled to, once, when it would sit below the half-height sheet's fold (the model in use) [D134]. */
export function InView({ children }: { children: ReactNode }) {
  const scroll = useContext(SheetScroll);
  const { height } = useWindowDimensions();
  const here = useRef<HostInstance>(null);
  const done = useRef(false);
  // Each measured on screen, never one against the other: Fabric's measureLayout throws when the sheet's native host
  // splits the two trees, and the row or the list can be gone by the next frame.
  const reveal = () => {
    if (done.current || !scroll?.current || !here.current) return;
    done.current = true;
    requestAnimationFrame(() => {
      try {
        scroll.current?.measureInWindow((_sx, top) => here.current?.measureInWindow((_x, y, _w, h) => {
          const at = y - top;
          if (Number.isFinite(at) && at + h > height / 2 - 48) scroll.current?.scrollTo({ y: Math.max(0, at - BAR - 8), animated: false });
        }));
      } catch {
        // Not where it can be measured: the sheet opens at its top.
      }
    });
  };
  return <View ref={here} onLayout={reveal}>{children}</View>;
}
/**
 * A glass sheet is up over this page's control: a white one there shines through as a bright blur, so it hides till
 * the sheet has gone [phone-polish D185]. Inside a sheet, false.
 */
export function useUnderSheet() {
  const inside = useContext(InSheet);
  return useSyncExternalStore(sheetsUp.subscribe, sheetsUp.get) > 0 && !inside;
}

/** The half/full sheet a small one is opened inside, which it holds at full height while it's up. */
const Under = createContext<{ low: { current: boolean }; cover: () => () => void } | null>(null);

/** A fit sheet's own width once iOS has laid it out: an iPad's is narrower than the window [D168]. */
const SheetWidth = createContext<number | null>(null);
/** As wide as the fit sheet it's in, so long lines wrap there; the window's until it is known. */
function Wide({ children }: { children: ReactNode }) {
  const screen = useWindowDimensions().width;
  return <View style={{ width: useContext(SheetWidth) ?? screen }}>{children}</View>;
}

/** Where a fading sheet's floating bar goes: over its fade, which would otherwise fade the bar too [D177]. */
const BarSlot = createContext<((bar: ReactNode) => void) | null>(null);

/** One edge of a sheet's fade, as a mask: clear at the sheet's edge, whole `height` in, over its last 24. Only its alpha counts. */
const Edge = ({ down, height = 24 }: { down: boolean; height?: number }) => (
  <Rectangle modifiers={[frame({ height }), foregroundStyle({ type: "linearGradient", colors: down ? [color.foreground, "clear"] : [...Array<string>(Math.round(height / 24)).fill("clear"), color.foreground], startPoint: { x: 0, y: 0 }, endPoint: { x: 0, y: 1 } })]} />
);

/**
 * The app's one sheet [phone-polish D144 D150]: plain glass where iOS has it, solid where it hasn't (D141, D4); a small
 * centred title between nothing and a round ✕, both floating; under them what it shows, then its one button. `fit`: as
 * tall as what it holds (a confirm, a prompt); else iOS's half and full heights. `hero`: a confirm's coloured icon over
 * a big centred question instead of the small title. ✕ or a drag down cancels, so no Cancel button.
 */
export function Sheet({ title, description, hero, footer, fit, pin, shut, follow, start = "large", onBack, onClose, children }: { title: string; description?: ReactNode; hero?: { Icon: ComponentType<IconProps>; tone: string; tint: string }; /** Its one button. */ footer?: ReactNode; fit?: boolean; /** Its button stays in sight under what scrolls, at half height too [D166]. */ pin?: boolean; /** Slides it down, as ✕ does: `onClose` once it has gone. */ shut?: boolean; /** Opens at its end and stays there as rows come, while the reader is there (a live thread). */ follow?: boolean; start?: "medium" | "large"; onBack?: () => void; onClose: () => void; children?: ReactNode }) {
  const { height } = useWindowDimensions();
  const top = useSafeAreaInsets().top;
  const glassy = useGlassy();
  // ✕ slides it down as a drag does; it's gone (or kept, and shown again) once iOS says so.
  const [open, setOpen] = useState(true);
  // A page of a flow draws in the flow's sheet, which closes as this page says.
  const flow = useContext(Flow);
  const inFlow = fit ? null : flow;
  const flowBack = useContext(SheetBack);
  const back = onBack ?? (inFlow ? flowBack : undefined);
  const afterClose = useRef<(() => void) | null>(null);
  const handleBack = back
    ? inFlow
      ? back
      : () => {
          afterClose.current = back;
          setOpen(false);
        }
    : undefined;
  useLayoutEffect(() => {
    if (inFlow) inFlow.page.current = onClose;
  });
  useEffect(() => {
    if (inFlow && shut) inFlow.shut();
  }, [inFlow, shut]);
  const foot = footer ? <View style={st.footer}>{footer}</View> : null;
  const scroll = useRef<ScrollViewInstance>(null);
  const atEnd = useRef(true);
  const following = follow && {
    scrollEventThrottle: 100,
    onScroll: ({ nativeEvent: e }: NativeSyntheticEvent<NativeScrollEvent>) => void (atEnd.current = e.contentSize.height - e.contentOffset.y - e.layoutMeasurement.height < 40),
    onContentSizeChange: () => atEnd.current && scroll.current?.scrollToEnd({ animated: false }),
  };
  const pinned = pin && !fit;
  const body = (
    <>
      {hero ? (
        <View style={st.hero}>
          <View style={[st.badge, { backgroundColor: hero.tint }]}><hero.Icon width={28} height={28} color={hero.tone} /></View>
          <Text accessibilityRole="header" style={st.heroTitle}>{title}</Text>
          {description ? <Text style={st.heroLine}>{description}</Text> : null}
        </View>
      ) : description ? <Text style={st.description}>{description}</Text> : null}
      {children}
      {pinned ? null : foot}
    </>
  );
  const page = (
    <>
      {fit ? (
        // Taller than the screen (a small phone, Larger Text), it scrolls under the bar, not past both edges [D169 D177].
        <Wide>
          <ScrollView style={{ maxHeight: height - top - 24 }} alwaysBounceVertical={false} keyboardShouldPersistTaps="handled">
            <SafeAreaView edges={["bottom"]} style={[st.card, hero && st.cardHero]}>{body}</SafeAreaView>
          </ScrollView>
        </Wide>
      ) : (
        <ScrollView ref={scroll} {...following} style={st.page} contentContainerStyle={[st.card, hero && st.cardHero]} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
          <SheetScroll.Provider value={scroll}>{body}</SheetScroll.Provider>
        </ScrollView>
      )}
      {pinned && foot ? <SafeAreaView edges={["bottom"]} style={st.pinned}>{foot}</SafeAreaView> : null}
      <SheetBar title={hero ? "" : title} onBack={handleBack} onClose={() => (inFlow ? inFlow.shut() : setOpen(false))} />
      {asks.Host ? <asks.Host /> : null}
    </>
  );
  if (inFlow) return page;
  return (
    <Native
      open={open && !shut}
      fit={fit}
      fade
      top={hero ? 24 : BAR}
      fill={glassy ? undefined : color.background}
      start={start}
      onClose={() => {
        setOpen(true);
        const go = afterClose.current;
        afterClose.current = null;
        (go ?? onClose)();
      }}
    >
      {page}
    </Native>
  );
}

/** Asks.tsx's host, set by it: a prompt or confirm asked while this sheet is in front shows over it. */
export const asks: { Host?: ComponentType } = {};

// iOS's own sheet buttons, not the nav bar's [D85].
const ROUND = [labelStyle("iconOnly"), buttonStyle("glass"), buttonBorderShape("circle"), controlSize("regular")];

/** iOS 26's bar over a sheet: a round glass Back (when there is one) and Close, the title centred between, floating over
 * the page, whose rows scroll on under it and fade out [phone-polish D31]. */
export function SheetBar({ title, onBack, onClose }: { title: string; onBack?: () => void; onClose: () => void }) {
  const slot = useContext(BarSlot);
  const backRef = useRef(onBack);
  backRef.current = onBack;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const hasBack = Boolean(onBack);
  const bar = useMemo(
    () => (
      <View style={st.bar}>
        <View style={st.barSide}>
          {hasBack && (
            <Host matchContents>
              <UIButton onPress={() => (haptic.soft(), backRef.current?.())} modifiers={ROUND}><DeskLabel title="Back" icon="ChevronLeft" /></UIButton>
            </Host>
          )}
        </View>
        <Text accessibilityRole="header" style={st.barTitle} numberOfLines={1}>{title}</Text>
        <View style={[st.barSide, { alignItems: "flex-end" }]}>
          <Host matchContents>
            <UIButton onPress={() => (haptic.soft(), closeRef.current())} modifiers={ROUND}><DeskLabel title="Close" icon="X" /></UIButton>
          </Host>
        </View>
      </View>
    ),
    [title, hasBack],
  );
  useLayoutEffect(() => slot?.(bar), [slot, bar]);
  useLayoutEffect(() => (slot ? () => slot(null) : undefined), [slot]);
  return slot ? null : bar;
}

/** Glass under a sheet: where iOS has Liquid Glass and Reduce Transparency is off [D103 D141]. */
export const useGlassy = () => !useReduceTransparency() && isLiquidGlassAvailable() && isGlassEffectAPIAvailable();

/** The flow a page's Sheet is in: the page in front's close, and the slide down. */
const Flow = createContext<{ page: { current: () => void }; shut: () => void } | null>(null);
/** Inherited Back action for a page in a SheetFlow (e.g. from Tabs), used when it has no inner onBack of its own. */
const SheetBack = createContext<(() => void) | undefined>(undefined);

/**
 * One sheet for pages moved between (a list and what it opens): each page's own Sheet draws inside it, so a move
 * neither drops the sheet nor brings a new one up at half height [D86 D114]. ✕ or a drag closes as the page in front
 * says; a page that goes back to the list there has the sheet come up again with it, as before.
 */
export function SheetFlow({ onBack, children }: { onBack?: () => void; children: ReactNode }) {
  const glassy = useGlassy();
  const [open, setOpen] = useState(true);
  const page = useRef<() => void>(() => {});
  const flow = useMemo(() => ({ page, shut: () => setOpen(false) }), []);
  return (
    <Native open={open} fade top={BAR} fill={glassy ? undefined : color.background} start="large" onClose={() => (setOpen(true), page.current())}>
      <Flow.Provider value={flow}>
        <SheetBack.Provider value={onBack}>{children}</SheetBack.Provider>
      </Flow.Provider>
    </Native>
  );
}

/**
 * A menu from the bottom: iOS's sheet, as tall as its rows; dragged down or a row picked closes it.
 * `onDismiss`: it has gone (`visible` false), so a sheet may open in its place.
 */
export function MenuSheet({ visible = true, onClose, onDismiss, children }: { visible?: boolean; onClose: () => void; onDismiss?: () => void; children: ReactNode }) {
  const [gone, setGone] = useState(!visible);
  const { height } = useWindowDimensions();
  useEffect(() => {
    if (visible) setGone(false);
  }, [visible]);
  if (gone) return null;
  return (
    <Native fit fade fill={color.popover} open={visible} onClose={() => (setGone(true), visible ? onClose() : onDismiss?.())}>
      {/* Sized to its rows, the sheet gives no width: its own, so long rows wrap; past 0.8 of the screen they scroll. */}
      <Wide>
        <SafeAreaView edges={["bottom"]}>
          <ScrollView style={{ maxHeight: height * 0.8 }} contentContainerStyle={st.menuIn} bounces={false}>{children}</ScrollView>
        </SafeAreaView>
      </Wide>
    </Native>
  );
}

// Warm Reduce Transparency at module load, defaulting to false (standard iOS) so first Thread open never remounts Rows.
let reduced = false;
void AccessibilityInfo.isReduceTransparencyEnabled().then((now) => {
  reduced = now;
}).catch(() => {});
/** Whether iOS's Reduce Transparency is on, kept as it changes. */
export function useReduceTransparency() {
  const [on, setOn] = useState(reduced);
  useEffect(() => {
    let live = true;
    const set = (now: boolean) => ((reduced = now), live && setOn(now));
    void AccessibilityInfo.isReduceTransparencyEnabled().then(set);
    const changed = AccessibilityInfo.addEventListener("reduceTransparencyChanged", set);
    return () => {
      live = false;
      changed.remove();
    };
  }, []);
  return on;
}


/** A menu's row, the desktop's DropdownMenuItem with its MenuRow: a 16 icon in grey, its title, a hint at its end. */
export function MenuItem({ icon, title, hint, destructive, disabled, onPress }: { icon?: ReactNode; title: string; hint?: string; /** It deletes or removes: red. */ destructive?: boolean; disabled?: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="menuitem" accessibilityState={{ disabled }} disabled={disabled} onPress={() => ((destructive ? haptic.rigid : haptic.select)(), onPress())} style={({ pressed }) => [st.item, pressed && { backgroundColor: color.fill }, disabled && { opacity: opacity.disabled }]}>
      {icon !== undefined ? <View style={st.icon}>{icon}</View> : null}
      <Text style={[st.itemText, destructive && { color: color.destructive }]} numberOfLines={1}>{title}</Text>
      {hint ? <Text style={st.hint} numberOfLines={1}>{hint}</Text> : null}
    </Pressable>
  );
}

/** The desktop's DropdownMenuLabel, `variant="heading"`: plain grey words over a group. */
export const MenuLabel = ({ children }: { children: string }) => <Text style={st.label}>{children}</Text>;

/** One row of the desktop's card (panel/source/rows.tsx Line): an icon in a 20 wide slot, its words, what ends them; a finger tall. */
export function Line({ icon, end, onPress, onPressIn, label, children }: { icon?: ReactNode; end?: ReactNode; onPress?: () => void; onPressIn?: () => void; label?: string; children: ReactNode }) {
  const row = (
    <>
      <View style={st.slot}>{icon}</View>
      <View style={{ flex: 1 }}>{children}</View>
      {end}
    </>
  );
  return onPress ? (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={() => (haptic.soft(), onPress())} onPressIn={onPressIn} style={({ pressed }) => [st.line, pressed && { backgroundColor: color.summaryRowHover }]}>{row}</Pressable>
  ) : (
    <View accessibilityLabel={label} style={st.line}>{row}</View>
  );
}

/** The floating bar's height: what the sheet holds starts under it. */
export const BAR = 72;

export const st = StyleSheet.create({
  // The desktop's dialog-card from the bottom, as tall as it needs: rounded-sheet, shadow-material, bg-material over a blur.
  host: { position: "absolute", width: 0, height: 0 },
  page: { flex: 1 },
  // Under the floating bar; a hero's icon starts level with its ✕.
  card: { paddingHorizontal: 16, paddingTop: BAR + 4, paddingBottom: 16, gap: 16 },
  cardHero: { paddingTop: 28 },
  // Clear of the foot's fade.
  pinned: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 24 },
  description: { fontSize: 15, lineHeight: 20, color: color.mutedForeground, textAlign: "center", marginTop: -8 },
  hero: { alignItems: "center", gap: 8, paddingHorizontal: 28 },
  badge: { width: 56, height: 56, borderRadius: 28, alignItems: "center", justifyContent: "center", marginBottom: 6 },
  heroTitle: { fontSize: 22, lineHeight: 28, fontWeight: "700", color: color.foreground, textAlign: "center" },
  heroLine: { fontSize: 15, lineHeight: 20, color: color.mutedForeground, textAlign: "center" },
  // Full width; of two, the last (the main one) on top.
  footer: { flexDirection: "column-reverse", alignItems: "stretch", gap: space(2) },
  bar: { position: "absolute", top: 0, left: 0, right: 0, zIndex: 1, flexDirection: "row", alignItems: "center", height: BAR, paddingHorizontal: 16, paddingTop: 8 },
  barSide: { width: 56 },
  barTitle: { flex: 1, textAlign: "center", fontSize: 17, fontWeight: "600", color: color.foreground },
  // What a dialog's parts show: a section's heading, its lines, a note, a red line, blue words that act.
  heading: { fontSize: 15, fontWeight: "600", color: color.foreground },
  body: { fontSize: 15, color: color.foreground },
  muted: { fontSize: 15, color: color.mutedForeground },
  note: { fontSize: 13, color: color.mutedForeground },
  error: { fontSize: 13, color: color.destructive },
  link: { fontSize: 15, color: color.link },
  menuIn: { paddingHorizontal: 12, paddingTop: 28, paddingBottom: 8 },
  item: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 48, paddingHorizontal: 12, borderRadius: 12 },
  icon: { width: spacing.iconMd, alignItems: "center", justifyContent: "center" },
  itemText: { fontSize: 17, color: color.foreground, flex: 1 },
  hint: { fontSize: 13, color: color.mutedForeground, flexShrink: 1 },
  label: { fontSize: 13, color: color.mutedForeground, paddingVertical: 6, paddingHorizontal: 12 },
  line: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: touch, paddingHorizontal: 16, borderRadius: 12 },
  slot: { minWidth: 24, alignItems: "center", justifyContent: "center" },
  lineText: { fontSize: 17, color: color.foreground },
});
