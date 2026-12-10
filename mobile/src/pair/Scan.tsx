import { CameraView, useCameraPermissions } from "expo-camera";
import * as Haptics from "expo-haptics";
import { useEffect, useRef, useState } from "react";
import { type LayoutRectangle, Linking, Pressable, StyleSheet, Text, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { X } from "../../../app/ui/src/icons";
import { Bolt } from "../../../app/ui/src/icons/composer";
import { Glass } from "../Glass";
import { color, space } from "../theme";
import { Bar, Round, useEdges } from "./art";

const HOLE = 262;
const CORNER = 46;

/**
 * The scanner as the Camera app's: the camera to the edges, dimmed outside a rounded square with its corners, the torch
 * and Enter code instead over it [D105]. `onScanned` says whether the code was Brigadier's; one that isn't keeps it
 * scanning with a line saying so. `paused`: a pairing card is over it. `sample` draws it without the camera.
 */
export function Scan({ onScanned, onClose, onCode, paused, sample }: { onScanned: (url: string) => boolean; onClose: () => void; onCode: () => void; paused?: boolean; sample?: boolean }) {
  const [permission, request] = useCameraPermissions();
  const [torch, setTorch] = useState(false);
  const [hit, setHit] = useState(false);
  const [wrong, setWrong] = useState(false);
  const [box, setBox] = useState<LayoutRectangle | null>(null);
  const done = useRef(false);
  const last = useRef("");
  const { bottom } = useEdges();
  useEffect(() => {
    if (!sample && permission && !permission.granted && permission.canAskAgain) void request();
  }, [permission]);
  const denied = !sample && permission && !permission.granted && !permission.canAskAgain;
  const read = (data: string) => {
    // The same wrong code, seen again each frame, says so once.
    if (done.current || paused || data === last.current) return;
    last.current = data;
    if (!onScanned(data)) return void (setWrong(true), Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning));
    done.current = true;
    setHit(true);
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  };
  const hole = box && { x: (box.width - HOLE) / 2, y: (box.height - HOLE) / 2 };
  const corner = hit ? color.success : color.primary;
  return (
    <View style={s.fill} onLayout={(e) => setBox(e.nativeEvent.layout)}>
      {!sample && permission?.granted && (
        <CameraView style={StyleSheet.absoluteFill} enableTorch={torch} barcodeScannerSettings={{ barcodeTypes: ["qr"] }} onBarcodeScanned={paused ? undefined : ({ data }) => read(data)} />
      )}
      {box && hole && (
        <>
          <Svg style={StyleSheet.absoluteFill} width={box.width} height={box.height} pointerEvents="none">
            <Path fillRule="evenodd" fill={color.imageViewer} fillOpacity={0.6} d={`M0 0H${box.width}V${box.height}H0Z${rounded(hole.x, hole.y, HOLE, 34)}`} />
          </Svg>
          <View pointerEvents="none" style={[s.frame, { left: hole.x, top: hole.y }]}>
            {CORNERS.map((at, n) => <View key={n} style={[s.corner, at, { borderColor: corner }]} />)}
          </View>
          <View pointerEvents="none" style={[s.caption, { top: hole.y - 96 }]}>
            <Text style={s.title}>{denied ? "Brigadier may not use the camera" : wrong && !hit ? "That isn’t a Brigadier code" : hit ? "Found it" : "Scan the code on your computer"}</Text>
            <Text style={s.small}>{denied ? "Allow it in Settings › Brigadier, or enter the code instead." : "Settings › Capabilities › Phone Connections in Brigadier"}</Text>
          </View>
        </>
      )}
      <Bar
        left={<Round Icon={X} label="Close" onPress={onClose} />}
        right={denied ? null : <Round Icon={Bolt} label={torch ? "Turn the light off" : "Turn the light on"} onPress={() => setTorch(!torch)} />}
      />
      {!paused && (
        <Pressable accessibilityRole="button" onPress={denied ? () => void Linking.openSettings() : onCode} style={[s.pill, { bottom: bottom + space(6) }]}>
          <Glass interactive style={s.pillGlass}>
            <Text style={s.pillText}>{denied ? "Open Settings" : "Enter code instead"}</Text>
          </Glass>
        </Pressable>
      )}
    </View>
  );
}

/** A rounded square's outline as a path: the dim's hole. */
const rounded = (x: number, y: number, n: number, r: number) =>
  `M${x + r} ${y}H${x + n - r}A${r} ${r} 0 0 1 ${x + n} ${y + r}V${y + n - r}A${r} ${r} 0 0 1 ${x + n - r} ${y + n}H${x + r}A${r} ${r} 0 0 1 ${x} ${y + n - r}V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`;

const W = 5;
const R = 26;
const CORNERS = [
  { left: 0, top: 0, borderRightWidth: 0, borderBottomWidth: 0, borderTopLeftRadius: R },
  { right: 0, top: 0, borderLeftWidth: 0, borderBottomWidth: 0, borderTopRightRadius: R },
  { left: 0, bottom: 0, borderRightWidth: 0, borderTopWidth: 0, borderBottomLeftRadius: R },
  { right: 0, bottom: 0, borderLeftWidth: 0, borderTopWidth: 0, borderBottomRightRadius: R },
];

const s = StyleSheet.create({
  fill: { flex: 1, backgroundColor: color.imageViewer },
  frame: { position: "absolute", width: HOLE, height: HOLE },
  corner: { position: "absolute", width: CORNER, height: CORNER, borderWidth: W },
  caption: { position: "absolute", left: space(6), right: space(6), alignItems: "center", gap: space(1.5) },
  title: { fontSize: 22, fontWeight: "700", color: color.primary, textAlign: "center", textShadowColor: color.imageViewer, textShadowRadius: 8 },
  small: { fontSize: 15, fontWeight: "500", color: color.foreground, textAlign: "center" },
  pill: { position: "absolute", alignSelf: "center" },
  pillGlass: { height: 48, paddingHorizontal: 22, borderRadius: 24, alignItems: "center", justifyContent: "center" },
  pillText: { fontSize: 16, fontWeight: "600", color: color.primary },
});
