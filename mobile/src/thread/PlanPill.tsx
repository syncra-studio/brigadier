// How far the agent is in its plan while it works, as the desktop's panel/plan-pill.tsx; a tap opens the plan.
import { useSyncExternalStore } from "react";
import { Pressable, Text } from "react-native";
import Svg, { Circle } from "react-native-svg";
import { planStep } from "../../../app/shared/rows";
import { Glass } from "../Glass";
import { haptic } from "../haptics";
import { lists } from "../mac/mac";
import { sheet } from "../sheets/open";
import { color, space, text } from "../theme";

const ROUND = 2 * Math.PI * 8;

export function PlanPill({ id }: { id: string }) {
  const row = useSyncExternalStore(lists.subscribe, () => lists.get().rows.find((each) => each.id === id));
  const step = row?.mark === "working" ? planStep(row.plan ?? []) : null;
  if (!step) return null;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${step.words}: ${step.text}`} accessibilityHint="Shows the plan" hitSlop={8} onPress={() => (haptic.soft(), sheet.set({ id, kind: "plan" }))}>
      <Glass interactive style={{ height: space(7), borderRadius: space(3.5), paddingLeft: space(1), paddingRight: space(2.5), flexDirection: "row", alignItems: "center", gap: space(1.5), overflow: "hidden" }}>
        <Svg width={20} height={20} viewBox="0 0 20 20" fill="none">
          <Circle cx={10} cy={10} r={8} strokeWidth={2.5} stroke={color.fillActive} />
          <Circle cx={10} cy={10} r={8} strokeWidth={2.5} strokeDasharray={[(step.done / step.of) * ROUND, ROUND]} transform="rotate(-90 10 10)" stroke={color.progress} />
          <Circle cx={10} cy={10} r={2.5} fill={color.foreground} />
        </Svg>
        <Text maxFontSizeMultiplier={1.2} style={{ ...text.xs, color: color.mutedForeground, fontVariant: ["tabular-nums"] }}>{step.words}</Text>
      </Glass>
    </Pressable>
  );
}
