// A worktree's setup under its launch's message, after the desktop's components/thread/setup.tsx.
import { ActivityIndicator, Text, View } from "react-native";
import type { Setup } from "../../../../app/shared/thread";
import { SETUP_TITLES, setupStepError, setupStepWords as words } from "../../../../app/shared/words";
import { color, space } from "../../theme";
import { Branch, Check, X } from "../../../../app/ui/src/icons";
import { ErrorLine, Glyph, Line, Live, Opening, RowIcon, s, Words } from "./parts";

const ICONS = { done: Check, failed: X };

/** Its steps open while it runs and when it fails, one line once done [D77]. */
export function SetupRow({ keep, setup }: { keep: string; setup: Setup }) {
  // Setup stays open through the agent launch, even after the branch is ready.
  const phase = setup.state;
  // The background script ends after the start: its failure opens the row once more.
  const late = setup.steps.some((step) => step.kind === "background" && step.state === "failed") ? ":background" : "";
  return (
    <Opening
      key={phase + late}
      keep={`${keep}:${phase}${late}`}
      initial={phase !== "done" || late !== ""}
      label={SETUP_TITLES[phase]}
      detail={setup.steps.map((step) => {
        const error = setupStepError(step);
        return (
          <View key={step.kind}>
            <Line>
              <Glyph>{step.state === "running" ? <ActivityIndicator size="small" color={color.mutedForeground} style={{ transform: [{ scale: 0.75 }] }} /> : <RowIcon icon={ICONS[step.state]} />}</Glyph>
              {step.state === "running" ? <Live style={s.shrink}>{words(step)}</Live> : <Text style={[s.row, s.shrink, step.state === "failed" && { color: color.destructive }]} numberOfLines={1}>{words(step)}</Text>}
            </Line>
            {error ? <View style={{ paddingLeft: space(6) }}><ErrorLine error={error} /></View> : null}
          </View>
        );
      })}
    >
      <Glyph><RowIcon icon={Branch} /></Glyph>
      <Words verb={SETUP_TITLES[phase]} />
    </Opening>
  );
}
