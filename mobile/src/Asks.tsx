// What ask.ts asks (a prompt, a confirm), drawn in the sheet in front, as iOS shows a sheet only over the one in front:
// each Sheet and the app's root hold a host, the newest draws it [D144 D150].
import { type ComponentRef, createContext, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { ScrollView, type ScrollViewInstance, StyleSheet, Text, TextInput, useWindowDimensions } from "react-native";
import { Check, MagnifyingGlassSmSearch } from "../../app/ui/src/icons";
import { store } from "../../app/shared/store";
import { asking, type Picking } from "./ask";
import { Confirm } from "./act/Confirm";
import { DialogButton } from "./Button";
import { Card, Input } from "./kit";
import { icon, ListRow } from "./sheets/group";
import { color } from "./theme";
import { asks, InView, MenuItem, MenuLabel, MenuSheet, Sheet, SheetScroll } from "./sheets/Sheet";

const hosts = store<readonly object[]>([]);
/** Inside what a host draws: its own Sheet holds no host. */
const Drawn = createContext(false);

export function Asks() {
  const drawn = useContext(Drawn);
  const [me] = useState(() => ({}));
  useLayoutEffect(() => {
    if (drawn) return;
    hosts.set([...hosts.get(), me]);
    return () => hosts.set(hosts.get().filter((host) => host !== me));
  }, [drawn]);
  const front = useSyncExternalStore(hosts.subscribe, () => hosts.get().at(-1) === me);
  const asked = useSyncExternalStore(asking.subscribe, asking.get);
  if (drawn || !front || !asked) return null;
  const end = () => asking.get()?.id === asked.id && asking.set(null);
  return (
    <Drawn.Provider value>
      {asked.kind === "menu" ? (
        <Menu key={asked.id} {...asked} onDone={(at) => (end(), asked.done(at))} />
      ) : asked.kind === "pick" ? (
        <Picker key={asked.id} {...asked} onDone={(at) => (end(), asked.done(at))} />
      ) : asked.kind === "text" ? (
        <Prompt key={asked.id} {...asked} onDone={(value) => (end(), asked.done(value))} />
      ) : (
        <Confirm key={asked.id} {...asked} args={[]} onDone={(reply) => (end(), asked.done(reply !== null))} />
      )}
    </Drawn.Provider>
  );
}
// Sheet draws this host; it can't import it, as this imports Sheet.
asks.Host = Asks;

/** A small sheet over the keyboard: its title, the field focused and selected, one button; the answer once it has gone. */
function Prompt({ title, initial = "", message, confirm = "Save", onDone }: { title: string; initial?: string; message?: string; confirm?: string; onDone: (value: string | null) => void }) {
  const [text, setText] = useState(initial);
  const [answer, setAnswer] = useState<string | null>(null);
  const field = useRef<ComponentRef<typeof TextInput>>(null);
  const selected = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <Sheet fit title={title} description={message} shut={answer !== null} onClose={() => onDone(answer)} footer={<DialogButton title={confirm} size="lg" onPress={() => setAnswer(text)} />}>
      <Input label={title} value={text} onChange={setText} ref={field} autoFocus onFocus={() => {
        if (selected.current || !initial.length) return;
        selected.current = true;
        timer.current = setTimeout(() => field.current?.setSelection(0, initial.length), 350);
      }} returnKeyType="done" onSubmitEditing={() => setAnswer(text)} />
    </Sheet>
  );
}

/** A picker's sheet, as tall as its rows up to most of the screen: a search over a long list, a ✓ on the one in use;
 * the pick once it has gone. It opens scrolled to the one in use [D134]. */
function Picker({ title, options, selected, Icon, note, lines, more = [], onDone }: Picking & { onDone: (at: number | null) => void }) {
  const { height } = useWindowDimensions();
  const scroll = useRef<ScrollViewInstance>(null);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<number | null>(null);
  const needle = query.trim().toLowerCase();
  const shown = [...options, ...more].map((label, at) => ({ label, at })).filter(({ label, at }) => (needle ? label.toLowerCase().includes(needle) : at < options.length));
  return (
    <Sheet fit title={title} shut={picked !== null} onClose={() => onDone(picked)}>
      {options.length > 7 || more.length > 0 ? <Input label={`Search ${title.toLowerCase()}`} value={query} onChange={setQuery} icon={icon(MagnifyingGlassSmSearch)} autoCapitalize="none" autoCorrect={false} /> : null}
      <ScrollView ref={scroll} style={{ maxHeight: height * 0.55 }} keyboardShouldPersistTaps="handled" bounces={false}>
        <SheetScroll.Provider value={scroll}>
          <Card inset={Icon ? 52 : 16}>
            {shown.map(({ label, at }) => {
              const row = <ListRow key={at} icon={Icon ? icon(Icon) : undefined} title={label} line={lines?.[at]} end={at === selected ? <Check width={17} height={17} color={color.foreground} /> : undefined} label={at === selected ? `${label}, chosen` : label} tap="select" onPress={() => setPicked(at)} />;
              return at === selected ? <InView key={at}>{row}</InView> : row;
            })}
          </Card>
        </SheetScroll.Provider>
      </ScrollView>
      {shown.length === 0 ? <Text style={st.note}>Nothing matches</Text> : null}
      {note ? <Text style={st.note}>{note}</Text> : null}
    </Sheet>
  );
}

const st = StyleSheet.create({
  note: { fontSize: 13, color: color.mutedForeground, textAlign: "center", paddingHorizontal: 16 },
});

/** An action menu where iOS has no Liquid Glass: the app's menu sheet, what it's for over its rows, the red one red;
 * the pick once it has gone. */
function Menu({ title, message, options, destructiveButtonIndex, disabledButtonIndices, onDone }: { title?: string; message?: string; options: readonly string[]; destructiveButtonIndex?: number; disabledButtonIndices?: number[]; onDone: (at: number | null) => void }) {
  const [picked, setPicked] = useState<number | null>(null);
  const over = [title, message].filter(Boolean).join(" · ");
  return (
    <MenuSheet visible={picked === null} onClose={() => onDone(null)} onDismiss={() => onDone(picked)}>
      {over ? <MenuLabel>{over}</MenuLabel> : null}
      {options.map((label, at) => <MenuItem key={at} title={label} destructive={at === destructiveButtonIndex} disabled={disabledButtonIndices?.includes(at)} onPress={() => setPicked(at)} />)}
    </MenuSheet>
  );
}
