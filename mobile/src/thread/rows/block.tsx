// The work between two replies as one row, after the desktop's thread/block.tsx.
import { StyleSheet, Text, View } from "react-native";
import { type BlockLine, blockMore, blockWords, loneStep, shownSteps } from "../../../../app/shared/blocks";
import type { StepLine } from "../../../../app/shared/lines";
import { Mcp } from "../../../../app/ui/src/icons";
import { Body } from "./body";
import { s, StepIcon, Toggle } from "./parts";

const Step = ({ step: { item, turn, batch }, bare }: { step: StepLine; bare: boolean }) => <Body item={item} turn={turn} step={bare} batch={batch} actions={false} />;

/**
 * What the work did and how long it took, opening to its steps in order. While it runs its newest steps show under it,
 * until a tap opens or shuts it. `open`: what the user's tap last made it.
 */
export function Block({ block, open, onToggle }: { block: BlockLine; open: boolean | undefined; onToggle: (id: string, open: boolean) => void }) {
  const only = loneStep(block);
  if (only) return <Step step={only} bare={false} />;
  const { words, kind, mcp } = blockWords(block);
  const shown = shownSteps(block, open);
  const more = blockMore(block, shown.length);
  return (
    <View>
      {/* A running block showing only its newest steps opens to them all; one already whole shuts. */}
      <Toggle open={shown.length > 0 && shown.length === block.steps.length} label={words + more} onPress={() => onToggle(block.id, shown.length < block.steps.length)}>
        <StepIcon kind={kind} icon={mcp ? Mcp : undefined} />
        {/* On a narrow screen the words are cut, never the time after them. */}
        <View style={st.words}>
          <Text style={[s.row, s.shrink]} numberOfLines={1}>{words}</Text>
          {more ? <Text style={[s.row, s.object, st.more]}>{more}</Text> : null}
        </View>
      </Toggle>
      {shown.length > 0 && (
        <View style={s.steps}>
          {shown.map((step) => <Step key={step.id} step={step} bare={open === true} />)}
        </View>
      )}
    </View>
  );
}

const st = StyleSheet.create({
  words: { flexDirection: "row", flexShrink: 1 },
  more: { fontVariant: ["tabular-nums"] },
});
