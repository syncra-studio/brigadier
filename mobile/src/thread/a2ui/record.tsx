import { useEffect, useRef, type ReactNode } from "react";
import { AccessibilityInfo, StyleSheet, Text, View } from "react-native";

import { compact, recordOf, type RecordPart } from "../../../../app/shared/a2ui/record";
import type { WidgetAnswer } from "../../../../app/shared/a2ui/use-answer";
import type { WidgetView } from "../../../../app/shared/a2ui/use-surface";
import { A2UI_WORDS as W, sentAt } from "../../../../app/shared/words";
import { CheckCircle, ExclamationMarkCircle, QuestionMarkCircle, Spinner } from "../../../../app/ui/src/icons";
import { DialogButton } from "../../Button";
import { Spin } from "../../compose/motion";
import { Card } from "../../kit";
import { color, container, fontWeight, space, text } from "../../theme";
import { ErrorLine, Glyph, RowIcon, s } from "../rows/parts";

/** A value this long, or of more than one line, goes under its label: shorter than the desktop's, the phone being narrower. */
const isLong = (value: string) => value.length > 24 || value.includes("\n");

/** A widget once it's answered or skipped, as the desktop's a2ui/record.tsx: what was answered, for good, from the press on. */
export function AnswerRecord({ view, answer, render, onRetry, onEdit }: {
  view: WidgetView;
  answer: WidgetAnswer;
  render: (id: string) => ReactNode;
  onRetry?: () => void;
  onEdit?: () => void;
}) {
  const { title, pressed, parts } = recordOf(view, answer);
  return <AnsweredCard title={title} pressed={pressed} parts={parts.filter((part) => answer.known || "node" in part)} narrow={compact(view)} answer={answer} render={render} onRetry={onRetry} onEdit={onEdit} />;
}

/** The record itself, an answered drawing's too. `parts`: what's under the head. */
export function AnsweredCard({ title, pressed = "", parts, narrow, answer, render, onRetry, onEdit }: {
  title: string;
  pressed?: string;
  parts: RecordPart[];
  narrow: boolean;
  answer: WidgetAnswer;
  render?: (id: string) => ReactNode;
  onRetry?: () => void;
  onEdit?: () => void;
}) {
  const { state } = answer;
  const skipped = answer.kind === "skipped";
  const at = sentAt(answer.at);
  const when = state === "sending" ? W.sending : state === "failed" ? W.notSent : skipped ? at : W.answered(at);
  // The button just pressed is gone: VoiceOver hears what took its place, and how it went.
  const was = useRef(state);
  useEffect(() => {
    if (state !== "done" || was.current !== state) AccessibilityInfo.announceForAccessibility([skipped && W.skipped, when, answer.error].filter(Boolean).join(". "));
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
        <DialogButton title={W.retry} variant="link-blue" size="inline" disabled={!onRetry} onPress={onRetry} />
        <DialogButton title={W.edit} variant="link-blue" size="inline" onPress={onEdit} />
      </View>
    </View>
  ) : null;
  if (skipped) {
    return (
      <View accessibilityLabel={title || W.group} style={{ gap: space(1) }}>
        <View style={r.head}>
          {mark}
          <Text style={[s.row, s.shrink]}>{W.skipped}{title ? <>: <Text style={s.object}>{title}</Text></> : null}</Text>
          <Text style={[s.small, r.when]}>{when}</Text>
        </View>
        {error}
      </View>
    );
  }
  const both = title !== "" && pressed !== "";
  return (
    <Card style={narrow ? { maxWidth: container.cardNarrow } : undefined}>
      <View accessibilityLabel={title || W.group} style={r.card}>
        <View style={r.head}>
          {mark}
          <Text accessibilityRole="header" style={[r.title, { flex: 1 }]}>{title || pressed}</Text>
          <Text style={[s.small, r.when, both && { flexShrink: 1, maxWidth: "60%" }]}>
            {both ? <><Text style={{ color: color.foreground }}>{pressed}</Text> · </> : null}{when}
          </Text>
        </View>
        {parts.length > 0 ? (
          <View style={r.parts}>
            {parts.map((part, index) => "node" in part ? <View key={index}>{render?.(part.node)}</View>
              : "heading" in part ? <Text key={index} accessibilityRole="header" style={r.title}>{part.heading}</Text>
              : (
                <View key={index} style={{ gap: space(1), maxWidth: container.cardNarrow }}>
                  {part.rows.map(({ label, value }, row) => (
                    <View key={row} accessible accessibilityLabel={`${label}: ${value}`} style={isLong(value) ? undefined : r.pair}>
                      <Text style={[r.words, { color: color.mutedForeground }, !isLong(value) && { flexShrink: 1 }]}>{label}</Text>
                      <Text style={[r.words, !isLong(value) && r.value]}>{value}</Text>
                    </View>
                  ))}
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
  parts: { gap: space(2), paddingLeft: space(7) },
  pair: { flexDirection: "row", justifyContent: "space-between", gap: space(4) },
  words: { ...text.sm, color: color.foreground, fontVariant: ["tabular-nums"] },
  value: { flexShrink: 0, maxWidth: "66%", textAlign: "right" },
});
