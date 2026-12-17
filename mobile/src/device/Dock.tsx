// The device screen's one-thumb Liquid Glass buttons; greyed and not pressable while this chat only looks (Looking.tsx).
import * as Haptics from "expo-haptics";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Moon } from "../../../app/ui/src/icons";
import { Glass } from "../Glass";
import { color, fontWeight, opacity, radius, space } from "../theme";

export function Dock({ android, keys, looking, onButton, onKeys, onDark, onShot }: { android: boolean; keys: boolean; looking: boolean; onButton: (name: string) => void; onKeys: () => void; onDark: () => void; onShot: () => void }) {
  const button = (name: string) => () => (void Haptics.selectionAsync(), onButton(name));
  return (
    <View style={[st.wrap, looking && { opacity: opacity.disabled }]} pointerEvents={looking ? "none" : "auto"}>
      <Glass style={st.dock}>
        <DockBtn label="Home" onPress={button("home")} />
        {android ? <DockBtn label="Back" onPress={button("back")} /> : null}
        <DockBtn label="Rotate" onPress={button("rotate")} />
        <DockBtn label="Keys" active={keys} onPress={() => (void Haptics.selectionAsync(), onKeys())} />
        <Pressable accessibilityRole="button" accessibilityLabel="Toggle Dark/Light" onPress={onDark} style={st.btn}>
          <Moon width={16} height={16} color={color.foreground} />
        </Pressable>
        <DockBtn label="Shot" onPress={onShot} />
      </Glass>
    </View>
  );
}

function DockBtn({ label, active, onPress }: { label: string; active?: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => [st.btn, active && st.active, pressed && { opacity: 0.65 }]}>
      <Text style={[st.label, active && st.activeLabel]}>{label}</Text>
    </Pressable>
  );
}

const st = StyleSheet.create({
  wrap: { alignItems: "center", paddingHorizontal: space(3), paddingVertical: space(2) },
  dock: { flexDirection: "row", alignItems: "center", gap: space(1), paddingHorizontal: space(2), paddingVertical: space(1), borderRadius: radius.capsule },
  btn: { minWidth: 44, height: 36, paddingHorizontal: 10, borderRadius: radius.capsule, alignItems: "center", justifyContent: "center" },
  active: { backgroundColor: color.primary },
  label: { fontSize: 13, fontWeight: fontWeight.medium, color: color.foreground },
  activeLabel: { color: color.primaryFg },
});
