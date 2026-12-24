import * as Clipboard from "expo-clipboard";
import { useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { KeyboardStickyView } from "react-native-keyboard-controller";
import { REACH_WORDS } from "../../../app/shared/away";
import { codeWords, CONNECTION_WORDS } from "../../../app/shared/words";
import { ChevronLeft, Copy } from "../../../app/ui/src/icons";
import { DialogButton } from "../Button";
import { Input } from "../kit";
import { mono, space, tracking } from "../theme";
import { Bar, BAR, Round, useEdges } from "./art";
import { st } from "./Connect";
import { readCode } from "./pair";

/** Enter code: the 16 characters the computer shows in its QR's place, typed or pasted; all 16 in, it connects by itself. */
/** `paused`: a pairing card is over it, so its white Connect doesn't shine through the glass [D185]. */
export function Code({ onCode, onBack, paused }: { onCode: (code: string) => void; onBack: () => void; paused?: boolean }) {
  const [typed, setTyped] = useState("");
  const code = readCode(typed);
  const { top, bottom } = useEdges();
  const take = (text: string) => {
    setTyped(text);
    const whole = readCode(text);
    if (whole) onCode(whole);
  };
  return (
    <View style={st.fill}>
      <Bar left={<Round Icon={ChevronLeft} label="Back" onPress={onBack} />} title={CONNECTION_WORDS.enterCode} />
      <ScrollView contentContainerStyle={[st.page, { paddingTop: top + BAR + space(8) }]} keyboardShouldPersistTaps="handled">
        <Text style={st.line}>{REACH_WORDS.codeWhere}</Text>
        <Input
          label="Code"
          value={typed}
          onChange={take}
          textAlign="center"
          textStyle={{ fontFamily: mono, letterSpacing: tracking.wider * 17 }}
          autoCapitalize="characters"
          autoCorrect={false}
          autoFocus
          placeholder={codeWords("XXXXXXXXXXXXXXXX")}
          onSubmitEditing={() => code && onCode(code)}
        />
        <Text style={[st.small, { textAlign: "center" }]}>Dashes and spaces don’t matter.</Text>
        <View style={{ alignSelf: "center" }}>
          <DialogButton title="Paste" Icon={Copy} variant="secondary" onPress={() => void Clipboard.getStringAsync().then(take)} />
        </View>
      </ScrollView>
      {/* On the keyboard's own track as the composer, 8 over it: a sheet's frame threw KeyboardAvoidingView's sums off. */}
      <KeyboardStickyView offset={{ opened: bottom - space(2) }}>
        <View style={[st.foot, { paddingBottom: bottom, opacity: paused ? 0 : 1 }]}>
          <DialogButton title="Connect" size="lg" onPress={() => code && onCode(code)} disabled={!code} />
        </View>
      </KeyboardStickyView>
    </View>
  );
}
