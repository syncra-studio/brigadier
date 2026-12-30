// The parts the phone's Settings pages are built from, the desktop's (settings/parts.tsx SettingsPage and
// SettingsSection, components/settings-card.tsx, settings-row.tsx) in iOS's own Settings look: the page's title in the
// sheet's bar, inset-grouped sections (a bold heading over a rounded group of rows, a grey footer under it), a row's
// label and line with its control at the end. A choice is iOS's own menu picker; a switch the kit's, as buttons are
// [D77]; a change is signed with no prompt, through `<Confirm>` first only where the desktop asks.
import { createContext, type ReactNode, useCallback, useContext, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Host, Picker, Text as UIText } from "@expo/ui/swift-ui";
import { disabled as off, labelsHidden, pickerStyle, tag, tint } from "@expo/ui/swift-ui/modifiers";
import * as Haptics from "expo-haptics";
import { type HostInstance, Pressable, ScrollView, type ScrollViewInstance, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { DialogButton } from "../Button";
import { haptic } from "../haptics";
import { Card, Heading, Hero, Input, Switch, TopFade } from "../kit";
import { useActiveGround } from "../lists/ground";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ChevronRight } from "../../../app/ui/src/icons";
import type { Frame } from "../../../app/shared/client";
import { changesOver, type Settings } from "../../../app/shared/settings";
import { store } from "../../../app/shared/store";
import { onForget } from "../cache";
import { macNow } from "../link";
import { readOrder, settingsOf } from "./state";
import { type Limit, usageTone } from "../../../app/shared/accounts";
import { signed } from "../act/act";
import { Confirm } from "../act/Confirm";
import type { Power } from "../powers/powers";
import { refusal } from "../powers/powers";
import { color, mono, space, text } from "../theme";
import { ErrorLine } from "../thread/rows/parts";

/** The sheet bar lives with the sheet now; Settings and the + sheet still take it from here. */
export { SheetBar } from "../sheets/Sheet";

/** Where a page puts its title: the sheet's bar, centred, as iOS's Settings has it. */
export const PageTitle = createContext<(title: string) => void>(() => {});
/** A page pushed under the stack's own bar (Settings), not in a sheet under `SheetBar` [phone-polish D44]. */
export const Pushed = createContext(false);

/** The row Settings search opens a page at, by its label. */
export const Found = createContext<string | undefined>(undefined);
/** Brings that row to the page's middle, once. */
const Bring = createContext<((row: HostInstance) => void) | undefined>(undefined);

/** `scroll` false holds the page still, as while a row is dragged. `hero`: the page's top as a card, the pairing stills'
 * look, its line and actions in it [D122]. `foot`: what sits at the screen's bottom, after the rows once they fill it. */
export function Page({ title, line, actions, hero, foot, scroll = true, children }: { title: string; line?: string; actions?: ReactNode; hero?: { art?: ReactNode; title?: string; live?: ReactNode }; foot?: ReactNode; scroll?: boolean; children: ReactNode }) {
  const top = useSafeAreaInsets().top;
  const setTitle = useContext(PageTitle);
  const pushed = useContext(Pushed);
  const ground = useActiveGround();
  useLayoutEffect(() => setTitle(title), [setTitle, title]);
  const scroller = useRef<ScrollViewInstance>(null);
  const brought = useRef(false);
  const bring = useCallback((row: HostInstance) => {
    if (brought.current) return;
    brought.current = true;
    const view = scroller.current;
    requestAnimationFrame(() => view?.measureInWindow((_x, _y, _w, tall) => view.getInnerViewRef()?.measureInWindow((_ix, start, _iw, all) => row.measureInWindow((_rx, y, _rw, h) => view.scrollTo({ y: Math.max(0, Math.min(all - tall, y - start - (tall - h) / 2)), animated: false })))));
  }, []);
  // Rows scroll on under the floating bar, which they start just under, with no band, and fade out under it as the thread's
  // do [D52 D77 D91 D165]. The ScrollView is the screen's first native view, the ground its own, so react-native-screens
  // finds it to hide iOS's edge effect [D91].
  return (
    <>
      <ScrollView ref={scroller} style={[st.page, ground.style]} scrollEnabled={scroll} contentInsetAdjustmentBehavior="never" contentContainerStyle={[st.column, pushed && { paddingTop: top + 52 }]} keyboardShouldPersistTaps="handled">
        {hero ? <Hero {...hero} line={line}>{actions}</Hero> : line || actions ? (
          <View style={st.header}>
            <Text style={st.pageLine}>{line}</Text>
            {actions}
          </View>
        ) : null}
        <Bring.Provider value={bring}>{children}</Bring.Provider>
        {foot ? <View style={st.foot}>{foot}</View> : null}
      </ScrollView>
      {/* Whole behind the title too, and gone by the first row's start, so no row reads through the bar. */}
      {pushed ? <TopFade top={top + 36} head={top + 36} bg={ground.top} /> : null}
    </>
  );
}

/** A heading over the kit's card of rows; `action`: what ends the heading (an Edit); `aside`: the desktop's words beside the heading, here its footer. */
export function Section({ title, aside, action, children }: { title?: string; aside?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <View style={st.section}>
      {title || action ? (
        <View style={st.sectionHead}>
          <View style={{ flex: 1 }}>{title ? <Heading title={title} /> : null}</View>
          {action}
        </View>
      ) : null}
      <Card>{children}</Card>
      {aside ? <Text style={st.footer}>{aside}</Text> : null}
    </View>
  );
}

/** A drill-in row's mark at its end. */
export const Chevron = () => <ChevronRight width={14} height={14} color={color.faintForeground} />;

/** One row: its label over its line (and what its last change failed with), its control at the end. */
/** `icon`: iOS Settings' tile before the words, the desktop's icon on a colour [D52]. */
export function Row({ label, line, error, icon, children, below }: { label: string; line?: string | null; error?: string | null; icon?: ReactNode; children?: ReactNode; below?: ReactNode }) {
  // The words' share grows with the text size, so a large one puts the control under them.
  const words = { minWidth: `${Math.min(100, 45 * useWindowDimensions().fontScale)}%` } as const;
  const found = useContext(Found);
  const bring = useContext(Bring);
  const box = useRef<HostInstance>(null);
  return (
    <View ref={box} onLayout={found === label ? () => box.current && bring?.(box.current) : undefined} style={st.rowBox}>
      <View style={st.row}>
        {icon}
        <View style={[st.rowText, words]}>
          <Text style={st.rowTitle}>{label}</Text>
          {line ? <Text style={st.rowLine}>{line}</Text> : null}
          <ErrorLine error={error} xs />
        </View>
        {children}
      </View>
      {below}
    </View>
  );
}

/** The desktop's Switch (the kit's): its value is the Mac's until a change of it lands. */
export const Toggle = Switch;

/** The desktop's Select as iOS's own menu picker: the value and its ⌃⌄, the choices in the system menu, the picked one checked [D77 D87]. */
export function Choice<V extends string>({ label, value, options, disabled, onChange }: { label: string; value: V; options: readonly { value: V; label: string; hint?: string }[]; disabled?: boolean; onChange: (value: V) => void }) {
  return (
    <Host matchContents>
      <Picker<string> label={label} selection={value} onSelectionChange={(picked) => picked !== value && (void Haptics.selectionAsync(), onChange(picked as V))} modifiers={[pickerStyle("menu"), labelsHidden(), tint(color.mutedForeground), off(Boolean(disabled))]}>
        {options.map((each) => <UIText key={each.value} modifiers={[tag(each.value)]}>{each.label}</UIText>)}
      </Picker>
    </Host>
  );
}

// One shown change at a time on each computer, so its replies come in the order they were made.
const saving = new Map<string, Promise<unknown>>();
/**
 * A page's changes: `ask` signs one (after its sheet, if it has `confirm`); taken, `onDone` gets the Mac's reply, else
 * the row that asked keeps why under it (`failed[key]`). `now`, for one with no sheet, shows it at once and gives what
 * settles it, told whether it was taken [D98, D21, D40].
 */
export function useChanges() {
  const [asked, setAsked] = useState<{ key: string; power: Power; onDone?: (reply: Frame) => void } | null>(null);
  const [failed, setFailed] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const took = (key: string, reply: Frame, onDone?: (reply: Frame) => void) =>
    reply.ok ? onDone?.(reply) : setFailed((all) => ({ ...all, [key]: refusal(reply) }));
  const ask = (key: string, power: Power, onDone?: (reply: Frame) => void, now?: () => (ok: boolean) => void): Promise<boolean> | undefined => {
    setFailed(({ [key]: _, ...rest }) => rest);
    if (power.confirm) return void setAsked({ key, power, onDone });
    const pk = macNow();
    const settle = now?.();
    setBusy((all) => ({ ...all, [key]: true }));
    const send = () => signed(power.args, undefined, pk);
    const sent = settle ? (saving.get(pk) ?? Promise.resolve()).then(send) : send();
    if (settle) saving.set(pk, sent);
    return sent.then((reply) => {
      setBusy(({ [key]: _, ...rest }) => rest);
      settle?.(Boolean(reply.ok));
      took(key, reply, onDone);
      return Boolean(reply.ok);
    });
  };
  const sheet = asked && (
    <Confirm
      {...asked.power}
      onDone={(reply) => {
        setAsked(null);
        if (reply) took(asked.key, reply, asked.onDone);
      }}
    />
  );
  return { ask, failed, busy, sheet };
}

// Changes on their way, by what they change.
const going = new Map<string, ReturnType<typeof changesOver<any>>>();
/**
 * Computer `pk`'s `what` shows `value` at once through `write` (a read asked before never putting the old one back);
 * refused, it shows the value last taken, or one chosen since; on another computer by then, nothing [D98].
 */
export function shown<T>(pk: string, what: string, read: () => T, write: (value: T) => void, value: T) {
  const id = `${pk}\n${what}`;
  const at = going.get(id) ?? changesOver(store(read()), (to) => macNow() === pk && write(to));
  going.set(id, at);
  const settle = at.add(() => value);
  return (ok: boolean) => {
    settle(ok);
    if (!at.busy()) going.delete(id);
  };
}
/** Settings with `change` shown at once; a read asked before it settles never lands over it. */
export const showSetting = (change: Partial<Settings>) => () => {
  const pk = macNow();
  readOrder(pk, "settings")();
  const settle = settingsOf(pk).add((was) => was && { ...was, ...change });
  return (ok: boolean) => {
    readOrder(pk, "settings")();
    settle(ok);
  };
};

/** A limit's figure: its name, the share used, in the desktop's tone. */
export const UsageText = ({ limit, suffix = "" }: { limit: Limit; suffix?: string }) => (
  <Text style={[st.rowLine, { color: { destructive: color.destructive, warning: color.warning, normal: color.mutedForeground }[usageTone(limit.used)] }]}>
    {`${limit.name}${suffix} · ${limit.used}% used`}
  </Text>
);

/** The floating bar's height: the page's rows start under it. */
const BAR = 72;

export const st = StyleSheet.create({
  // iOS 26's inset-grouped sheet over the active Space/Inbox ground (zero status-bar seam).
  page: { flex: 1 },
  column: { flexGrow: 1, paddingHorizontal: 16, paddingTop: BAR + 16, paddingBottom: space(12), gap: space(8) },
  foot: { marginTop: "auto", gap: space(3) },
  // The page's words over its buttons, each its own width [D87].
  header: { alignItems: "flex-start", gap: space(3), paddingHorizontal: 20 },
  pageLine: { fontSize: 15, color: color.mutedForeground },
  tile: { width: 29, height: 29, borderRadius: 7, alignItems: "center", justifyContent: "center" },
  bigTile: { width: 52, height: 52, borderRadius: 26 },
  // iOS 26's inset-grouped list: groups rounded 26 and 16 in, no border, bold headings over them, 17 pt rows at least 52 tall [D52 D77].
  section: { gap: 8 },
  // The pairing stills' small heading over a card (the kit's Heading) [D122].
  sectionHead: { flexDirection: "row", alignItems: "center", gap: space(2), paddingRight: 16 },
  footer: { fontSize: 13, color: color.mutedForeground, paddingHorizontal: 16 },
  hair: { marginLeft: 16, height: StyleSheet.hairlineWidth, backgroundColor: color.divider },
  rowBox: { minHeight: 52, justifyContent: "center", paddingHorizontal: 16, paddingVertical: 11, gap: space(2) },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(3) },
  rowText: { flexGrow: 1, flexShrink: 1, flexBasis: "40%", gap: 2 },
  // The pairing stills' row: a 16 pt title over a 14 pt line [D122].
  rowTitle: { fontSize: 16, lineHeight: 21, color: color.foreground },
  rowLine: { fontSize: 14, lineHeight: 19, color: color.mutedForeground },
  pressed: { backgroundColor: color.fill },
  mono: { ...text.xs, color: color.mutedForeground, fontFamily: mono },
});

// What's typed and not saved, by its computer, page and label: kept past its page, and back in its field when a save fails.
const drafts = store<Record<string, string | undefined>>({});
// Each text's newest save on its way: only that one, failing, puts its words back.
const newest = new Map<string, object>();
onForget.add((pk) => {
  const others = ([key]: [string, unknown]) => !key.startsWith(`${pk}\n`);
  drafts.set(Object.fromEntries(Object.entries(drafts.get()).filter(others)));
  for (const key of [...newest.keys()]) if (!others([key, null])) newest.delete(key);
});

/** A row that opens a page, at the row it names. */
export const LinkRow = ({ label, line, onPress }: { label: string; line?: string; onPress: () => void }) => (
  <Pressable accessibilityRole="button" onPress={() => (haptic.soft(), onPress())} style={({ pressed }) => pressed && st.pressed}>
    <Row label={label} line={line}>
      <Chevron />
    </Row>
  </Pressable>
);

/** A saved text value, kept while editing; Save sends only the user's explicit change (`onSave` says whether it was taken). `of`: whose it is, where another page has the same label. */
export function TextSetting({ of = "", label, value, line, placeholder, maxLength, error, multiline, onSave }: { of?: string; label: string; value: string; line?: string; placeholder?: string; maxLength?: number; error?: string; multiline?: boolean; onSave: (value: string) => Promise<boolean> | undefined }) {
  const key = `${macNow()}\n${of}\n${label}`;
  const typed = useSyncExternalStore(drafts.subscribe, () => drafts.get()[key]);
  const put = (text?: string) => drafts.set({ ...drafts.get(), [key]: text });
  const save = (next: string) => {
    put();
    const mine = {};
    newest.set(key, mine);
    void onSave(next)?.then((taken) => {
      if (newest.get(key) !== mine) return;
      newest.delete(key);
      // What was typed since the save stays.
      if (!taken && drafts.get()[key] === undefined) put(next);
    });
  };
  return <Row label={label} line={line} error={error} below={<View style={{ gap: space(2) }}>
    <Input label={label} placeholder={placeholder} maxLength={maxLength} value={typed ?? value} onChange={(text) => put(text === value ? undefined : text)} multiline={multiline} autoCapitalize="none" autoCorrect={false} />
    {typed !== undefined && typed !== value ? <DialogButton title="Save" size="sm" onPress={() => save(typed)} /> : null}
  </View>} />;
}
