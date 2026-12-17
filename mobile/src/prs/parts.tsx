// The phone's PR controls use the same card, field and button kit as its other sheets.
import { type ComponentProps, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { Input } from "../kit";
import type { Frame } from "../../../app/shared/client";
import { DialogButton } from "../Button";
import { color, opacity, space } from "../theme";
import { ChevronLeft } from "../../../app/ui/src/icons";
import { group } from "../sheets/group";

export type Act = (verb: string, ...rest: string[]) => Promise<boolean>;
export type Read = (args: string[]) => Promise<Frame>;

export function Action({ title, disabled, Icon, onPress }: { title: string; disabled?: boolean; Icon?: ComponentProps<typeof DialogButton>["Icon"]; onPress: () => void }) {
  return <View style={{ alignSelf: "flex-start" }}><DialogButton title={title} variant="soft" size="sm" disabled={disabled} Icon={Icon} onPress={onPress} /></View>;
}

export function Field({ label, value, onChange, multiline = false, disabled }: { label: string; value: string; onChange: (text: string) => void; multiline?: boolean; disabled?: boolean }) {
  return <Input label={label} value={value} onChange={onChange} multiline={multiline} editable={!disabled} autoCapitalize="none" autoCorrect={false} />;
}

export function Writer({ label, verb = label, initial = "", busy, optional, onSend, onCancel }: { label: string; /** Its button's words, when not the label. */ verb?: string; initial?: string; busy: boolean; optional?: boolean; onSend: (text: string) => Promise<boolean>; onCancel?: () => void }) {
  const [text, setText] = useState(initial);
  return <View style={{ gap: space(2) }}>
    <Field label={label} value={text} onChange={setText} multiline disabled={busy} />
    <View style={{ flexDirection: "row", gap: space(2), flexWrap: "wrap" }}>
      {onCancel ? <DialogButton title="Cancel" variant="secondary" disabled={busy} onPress={onCancel} /> : null}
      <DialogButton title={verb} busy={busy} disabled={!optional && !text.trim()} onPress={() => void onSend(text).then((ok) => ok && setText(""))} />
    </View>
  </View>;
}

/** The way back from a PR, as a sheet's ‹. */
export function Back({ title, onPress }: { title: string; onPress: () => void }) {
  return <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [group.back, pressed && { opacity: opacity.dialogClose }]}>
    <ChevronLeft width={17} height={17} color={color.link} />
    <Text style={group.backText}>{title}</Text>
  </Pressable>;
}

/** A read that failed, as one quiet line: the git host or network not answering reads as that, anything else as itself. */
export function calm(error: string, kept: boolean) {
  const away = /HTTP 5\d\d|timed? ?out|could not resolve|connection|network|offline/i.test(error);
  return `${away ? "The git host isn't answering right now." : error.split("\n")[0]} ${kept ? "Showing the last read; pull down to try again." : "Pull down to try again."}`;
}
