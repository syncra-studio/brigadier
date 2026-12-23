// The one place a line becomes a row, as the desktop's thread/rows.tsx LineRow: the list owns the column, the row its content.
import { Component, memo, type ReactNode } from "react";
import { Text } from "react-native";
import Reanimated, { FadeIn } from "react-native-reanimated";
import { datedWords } from "../../../app/shared/words";
import { space } from "../theme";
import type { Gap, Line } from "../../../app/shared/lines";
import { A2uiRow } from "./rows/a2ui";
import { Body } from "./rows/body";
import { DrawingRow } from "./rows/drawing";
import { Files } from "./rows/files";
import { AnswerMarks } from "./rows/message";
import { ErrorState, s } from "./rows/parts";
import { SetupRow } from "./rows/setup";
import { GroupLine } from "./rows/body";
import { WorkHeader } from "./rows/work";

// The first row 32 under the top; then an even 12 between rows [D84], and 32 over the user's message.
const GAPS: Record<Gap, number> = { first: space(8), input: space(8), steer: space(6), turn: space(3), part: space(3), step: space(1), stack: space(3) };

/** A row a turn just added fades in as the rows above slide up (Thread.tsx) [D130]. */
const ENTER = FadeIn.duration(180);

/** `dated`: a user's message with its date above, as `datedMessages` says; `fresh`: it just came, at the newest row. */
export const Row = memo(function Row({ line, onToggle, dated, fresh, session, mac }: { line: Line; onToggle: (id: string) => void; dated?: boolean; fresh?: boolean; session?: string; mac?: string }) {
  // A widget's response is shown on its widget: a computer yet to update still sends a message for it.
  if (line.type === "item" && line.item.kind === "message" && line.item.draft?.a2ui) return null;
  const at = dated && line.type === "item" && line.item.kind === "message" ? line.item.sentAt : undefined;
  return (
    <Reanimated.View entering={fresh ? ENTER : undefined} style={{ paddingTop: GAPS[line.gap] }}>
      {at !== undefined && <Text style={[s.row, s.label, { textAlign: "center", paddingBottom: space(3) }]}>{datedWords(at)}</Text>}
      <DrawBoundary summary={line.type === "item" && line.item.kind === "message" ? "This message couldn’t be shown" : "This part couldn’t be shown"}>
        {line.type === "setup" ? (
          <SetupRow keep={line.id} setup={line.setup} />
        ) : line.type === "marks" ? (
          <AnswerMarks time={line.item.sentAt} text={line.item.text} at={line.item.turnId} />
        ) : line.type === "work" ? (
          <WorkHeader turn={line.turn} work={line.work} fold={line.fold} toggleKey={line.toggleKey} open={line.open} onToggle={onToggle} />
        ) : line.type === "files" ? (
          <Files keep={line.id} {...line.made} />
        ) : line.type === "group" ? (
          <GroupLine {...line} onToggle={onToggle} />
        ) : line.item.kind === "a2ui" ? (
          <A2uiRow item={line.item} session={session} mac={mac} />
        ) : line.item.kind === "drawing" ? (
          <DrawingRow item={line.item} session={session} mac={mac} />
        ) : (
          <Body item={line.item} turn={line.turn} step={line.step} batch={line.batch} pictures={line.pictures} under={line.under} actions={line.item.kind !== "message" || !line.item.final || line.actions === true} />
        )}
      </DrawBoundary>
    </Reanimated.View>
  );
});

/** A row that throws while it's drawn leaves the rest of the thread standing; Try again only draws it afresh (D490). */
export class DrawBoundary extends Component<{ summary: string; children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }
  override render() {
    const { error } = this.state;
    return error ? <ErrorState summary={this.props.summary} details={error.stack ?? error.message} onRetry={() => this.setState({ error: null })} /> : this.props.children;
  }
}
