import { useEffect, useRef } from "react";
import { AccessibilityInfo, StyleSheet, Text, View } from "react-native";

import { DRAW_WORDS as D } from "../../../../app/shared/draw";
import type { DrawAnswer } from "../../../../app/shared/draw-answer";
import { sentAt } from "../../../../app/shared/words";
import { CheckCircle, ExclamationMarkCircle, QuestionMarkCircle, Spinner } from "../../../../app/ui/src/icons";
import { DialogButton } from "../../Button";
import { Spin } from "../../compose/motion";
import { Card } from "../../kit";
import { color, container, fontWeight, space, text } from "../../theme";
import { ErrorLine, Glyph, RowIcon, s } from "./parts";

/** A value this long, or of more than one line, goes under its label: shorter than the desktop's, the phone being narrower. */
const isLong = (value: string) => value.length > 24 || value.includes("\n");

/** A drawing once it's answered or skipped, as the desktop's thread/drawing-answer.tsx: what was answered, for good, from the press on. */
export function AnsweredCard({ title, rows, answer, onRetry, onEdit }: {
  title: string;
  rows: { label: string; value: string }[];
  answer: DrawAnswer;
  onRetry?: () => void;
  onEdit?: () => void;
}) {
  const { state } = answer;
  const skipped = answer.kind === "skipped";
  const at = sentAt(answer.at);
  const when = state === "sending" ? D.sending : state === "failed" ? D.notSent : skipped ? at : D.answered(at);
  // The button just pressed is gone: VoiceOver hears what took its place, and how it went.
  const was = useRef(state);
  useEffect(() => {
    if (state !== "done" || was.current !== state) AccessibilityInfo.announceForAccessibility([skipped && D.skipped, when, answer.error].filter(Boolean).join(". "));
    was.current = state;
  }, [state]);
  const mark = (
    <Glyph>
      {state === "sending" ? <Spin><RowIcon icon={Spinner} /></Spin>
        : state === "failed" ? <RowIcon icon={ExclamationMarkCircle} tint={color.destructive} />
        : skipped ? <RowIcon icon={QuestionMarkCircle} />
        : <RowIcon icon={CheckCircle} tint={color.success} />}
    </Glyph>
  );
  const error = state === "failed" ? (
    <View style={{ gap: space(1) }}>
      <ErrorLine error={answer.error} />
      <View style={{ flexDirection: "row", gap: space(4) }}>
        <DialogButton title={D.retry} variant="link-blue" size="inline" disabled={!onRetry} onPress={onRetry} />
        <DialogButton title={D.edit} variant="link-blue" size="inline" onPress={onEdit} />
      </View>
    </View>
  ) : null;
  if (skipped) {
    return (
      <View accessibilityLabel={title} style={{ gap: space(1) }}>
        <View style={r.head}>
          {mark}
          <Text style={[s.row, s.shrink]}>{D.skipped}: <Text style={s.object}>{title}</Text></Text>
          <Text style={[s.small, r.when]}>{when}</Text>
        </View>
        {error}
      </View>
    );
  }
  return (
    <Card style={{ maxWidth: container.cardNarrow }}>
      <View accessibilityLabel={title} style={r.card}>
        <View style={r.head}>
          {mark}
          <Text accessibilityRole="header" style={[r.title, { flex: 1 }]}>{title}</Text>
          <Text style={[s.small, r.when]}>{when}</Text>
        </View>
        {rows.length > 0 ? (
          <View style={r.rows}>
            {rows.map(({ label, value }, row) => (
              <View key={row} accessible accessibilityLabel={`${label}: ${value}`} style={isLong(value) ? undefined : r.pair}>
                <Text style={[r.words, { color: color.mutedForeground }, !isLong(value) && { flexShrink: 1 }]}>{label}</Text>
                <Text style={[r.words, !isLong(value) && r.value]}>{value}</Text>
              </View>
            ))}
          </View>
        ) : null}
        {error}
      </View>
    </Card>
  );
}

const r = StyleSheet.create({
  card: { paddingHorizontal: space(4), paddingVertical: space(3), gap: space(2) },
  head: { flexDirection: "row", alignItems: "flex-start", gap: space(2) },
  title: { ...text.sm, fontWeight: fontWeight.medium, color: color.foreground },
  when: { flexShrink: 0, textAlign: "right", fontVariant: ["tabular-nums"] },
  // Under the title, past its mark.
  rows: { gap: space(1), paddingLeft: space(7) },
  pair: { flexDirection: "row", justifyContent: "space-between", gap: space(4) },
  words: { ...text.sm, color: color.foreground, fontVariant: ["tabular-nums"] },
  value: { flexShrink: 0, maxWidth: "66%", textAlign: "right" },
});
