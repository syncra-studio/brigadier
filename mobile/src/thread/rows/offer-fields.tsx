// A setup or suggestion card's details, each in its own box, short ones side by side where they fit. A press on one picks
// in a sheet: a SwiftUI control hosted in the thread leaves its row as it scrolls.
import { DatePicker, Host } from "@expo/ui/swift-ui";
import { datePickerStyle, labelsHidden, tint } from "@expo/ui/swift-ui/modifiers";
import { type ComponentRef, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, type TextInput, useWindowDimensions, View } from "react-native";
import type { OfferField } from "../../../../app/shared/offer";
import { OFFER_WORDS as W, type OfferFields } from "../../../../app/shared/offer-state";
import { DAYS } from "../../../../app/shared/scheduled";
import { Check, ChevronDown } from "../../../../app/ui/src/icons";
import { pick } from "../../ask";
import { DialogButton } from "../../Button";
import { haptic } from "../../haptics";
import { Card, Input } from "../../kit";
import { ListRow } from "../../sheets/group";
import { Sheet } from "../../sheets/Sheet";
import { color, opacity, radius, space, text, touch } from "../../theme";
import { LARGE } from "./offer-look";
import { RowIcon } from "./parts";

export const Fields = ({ of, locked }: { of: OfferFields; locked: boolean }) =>
  of.asked.length ? <View style={s.fields}>{of.asked.map((field) => <Field key={field.key} field={field} value={of.value(field)} onChange={(next) => of.set(field, next)} locked={locked} />)}</View> : null;

type Control = { field: OfferField; value: string; onChange: (next: string) => void; locked: boolean };

function Field(props: Control) {
  const { type } = props.field;
  if (type === "choice") return <Chosen {...props} />;
  if (type === "time" || type === "date") return <When {...props} type={type} />;
  if (type === "days") return <Days {...props} />;
  return <Words {...props} />;
}

const Name = ({ field }: { field: OfferField }) => (
  <View style={s.name}>
    <Text style={s.label}>{field.label}</Text>
    {field.hint ? <Text style={s.hint}>{field.hint}</Text> : null}
  </View>
);

/** The whole box is the press. */
function Line({ field, shown, locked, onPress }: { field: OfferField; shown: string; locked: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${field.label}, ${shown}`} accessibilityHint={field.hint ?? undefined} accessibilityState={{ disabled: locked }} disabled={locked} onPress={() => (haptic.soft(), onPress())} style={({ pressed }) => [s.tile, s.line, (pressed || locked) && { opacity: opacity.disabled }]}>
      <Name field={field} />
      <View style={s.value}>
        <Text style={s.shown} numberOfLines={2}>{shown}</Text>
        <RowIcon icon={ChevronDown} size={13} />
      </View>
    </Pressable>
  );
}

function Chosen({ field, value, onChange, locked }: Control) {
  const options = field.options ?? [];
  const at = options.findIndex((each) => each.value === value);
  const ask = async () => {
    const next = await pick({ title: field.label, options: options.map((each) => each.label), selected: at });
    if (next !== null) onChange(options[next]!.value);
  };
  return <Line field={field} shown={options[at]?.label ?? value} locked={locked} onPress={() => void ask()} />;
}

/** One detail's own sheet; what's picked stands at once, Done closes it (`onDone` first). */
function useSheet(title: string, onDone?: () => void) {
  const [up, setUp] = useState<"open" | "shut" | null>(null);
  return {
    open: () => setUp("open"),
    around: (children: React.ReactNode) =>
      up ? <Sheet fit title={title} shut={up === "shut"} onClose={() => setUp(null)} footer={<DialogButton title="Done" size="lg" onPress={() => (onDone?.(), setUp("shut"))} />}>{children}</Sheet> : null,
  };
}

const two = (n: number) => String(n).padStart(2, "0");
/** "09:30" or "2026-01-31" as the picker's own date and back; what isn't one yet stands as now. */
const picked = (type: "time" | "date", value: string) => {
  const at = new Date(type === "time" ? `2000-01-01T${value}:00` : `${value}T12:00:00`);
  return Number.isNaN(at.getTime()) ? new Date() : at;
};
const written = (type: "time" | "date", at: Date) => (type === "time" ? `${two(at.getHours())}:${two(at.getMinutes())}` : `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`);

function When({ field, type, value, onChange, locked }: Control & { type: "time" | "date" }) {
  // A wheel left where it opened never says so: Done takes what it shows.
  const sheet = useSheet(field.label, () => value || onChange(written(type, picked(type, value))));
  return (
    <>
      <Line field={field} shown={!value ? "Choose" : type === "time" ? value : picked(type, value).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })} locked={locked} onPress={sheet.open} />
      {sheet.around(
        <View style={s.wheel}>
          <Host matchContents ignoreSafeArea="all">
            <DatePicker title={field.label} selection={picked(type, value)} displayedComponents={[type === "time" ? "hourAndMinute" : "date"]} onDateChange={(at) => onChange(written(type, at))} modifiers={[datePickerStyle("wheel"), labelsHidden(), tint(color.link)]} />
          </Host>
        </View>,
      )}
    </>
  );
}

function Days({ field, value, onChange, locked }: Control) {
  const sheet = useSheet(field.label);
  const on = value.split(",").filter(Boolean);
  const names = DAYS.filter((each) => on.includes(String(each.day))).map((each) => each.name);
  return (
    <>
      <Line field={field} shown={names.length > 2 ? names.map((name) => name.slice(0, 3)).join(", ") : names.join(", ") || "Choose"} locked={locked} onPress={sheet.open} />
      {sheet.around(
        <Card>
          {DAYS.map((each) => {
            const day = String(each.day);
            const chosen = on.includes(day);
            return <ListRow key={day} title={each.name} label={chosen ? `${each.name}, chosen` : each.name} tap="select" end={chosen ? <Check width={17} height={17} color={color.foreground} /> : undefined} onPress={() => onChange((chosen ? on.filter((one) => one !== day) : [...on, day]).sort().join(","))} />;
          })}
        </Card>,
      )}
    </>
  );
}

/** Typed words: a short one at the box's end, several lines or one with a hint under its name. A press anywhere on it starts typing. */
function Words({ field, value, onChange, locked }: Control) {
  const long = field.type === "long";
  // Under its name when that needs the room.
  const under = long || !!field.hint || useWindowDimensions().fontScale >= LARGE;
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  // It keeps its own text while it's typed in: handed back on each key, a fast typist's letters land out of order.
  const [first] = useState(value);
  return (
    <Pressable accessible={false} disabled={locked} onPress={() => input.current?.focus()} style={[s.tile, s.whole, !under && [s.line, s.typing]]}>
      <Name field={field} />
      <Input
        bare
        ref={input}
        label={field.label}
        defaultValue={first}
        onChange={onChange}
        secure={field.type === "secret"}
        multiline={long}
        placeholder={field.optional ? W.optional : ""}
        editable={!locked}
        style={under ? undefined : s.words}
        textStyle={long ? s.prose : under ? s.typedUnder : s.typed}
        {...(field.type === "secret" && { autoCapitalize: "none" as const, autoCorrect: false, textContentType: "oneTimeCode" as const })}
      />
    </Pressable>
  );
}

const s = StyleSheet.create({
  fields: { flexDirection: "row", flexWrap: "wrap", gap: space(2) },
  tile: { flexGrow: 1, maxWidth: "100%", minHeight: touch, paddingHorizontal: space(3), paddingVertical: space(2), borderRadius: radius.control, backgroundColor: color.fill },
  whole: { width: "100%" },
  line: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space(3) },
  // The field brings its own 44.
  typing: { paddingVertical: 0 },
  name: { flexShrink: 1 },
  label: { ...text.sm, color: color.mutedForeground },
  hint: { ...text.xs, color: color.quietForeground },
  value: { flexShrink: 1, flexDirection: "row", alignItems: "center", gap: space(1) },
  shown: { flexShrink: 1, fontSize: 15, lineHeight: 20, textAlign: "right", color: color.foreground },
  words: { flex: 1, minWidth: "45%" },
  typed: { fontSize: 15, textAlign: "right", paddingVertical: 0 },
  typedUnder: { fontSize: 15, paddingVertical: 0 },
  prose: { fontSize: 15, lineHeight: 20, maxHeight: 128, paddingTop: 0, paddingBottom: 0 },
  wheel: { alignItems: "center" },
});
