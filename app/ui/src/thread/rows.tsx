import { memo, useContext } from "react";

import { COLUMN } from "../components/composer/composer";
import { AnswerMarks } from "../components/thread/message";
import { Body, GroupLine } from "../components/thread/body";
import { RewindContext } from "../components/thread/rewind";
import { LiveTurn } from "../components/thread/swap";
import { RefreshesRow, WorkHeader } from "../components/thread/work";
import { SwitchRow } from "../accounts/limit";
import { SideLine } from "../session/side";
import { BangRow } from "../session/bang-row";
import { ForkAction, ForkedLine } from "../session/fork";
import { FailedNotice, GoOn } from "../session/notices";
import { SetupRow } from "../components/thread/setup";
import { DrawBoundary } from "../components/thread/error-state";
import { Pictures } from "../components/thread/pictures";
import { PeerRow } from "../peers/live";
import { OvernightRow } from "../sessions/overnight-row";
import { SubagentRow } from "../workers/subagents";
import { BoardLineRow, BoardRow } from "../mockup/board-card";
import { OfferRow } from "../offer/card";
import { RaiseAction } from "../offer/raise";
import { AppRow } from "./app-card";
import { DrawingRow } from "./drawing";
import { type Gap, isLive, type Line } from "./lines";
import "./markdown.css";

// The first row 32 under the pane's top, find's bar over it [D205]; then an even 12 between rows [D84], and 32 over
// the user's message: 64 from the answer's words, its actions between; 24 over and under a steer.
const GAPS: Record<Gap, string> = { first: "pt-8", input: "pt-8", steer: "pt-6", turn: "pt-3", part: "pt-3", step: "pt-1", stack: "pt-3" };

type LineProps = Line & { onToggle: (id: string) => void; dated?: boolean; older?: boolean };

/**
 * The one place a line becomes a row component: the kit's thread rows plug in here. The list owns the column and
 * the space above each row; a row draws only its content. Rows draw again only when one of their props changes.
 */
export const LineRow = memo(function LineRow(props: LineProps) {
  const rewind = useContext(RewindContext);
  const gone = rewind?.gone("item" in props ? props.item.n : undefined, "turn" in props ? props.turn?.id : undefined);
  const fork = "turn" in props && props.turn && <ForkAction at={props.turn.id} />;
  // A lone step takes its run's live line's place.
  const lone = props.type === "item" && (props.item.kind === "tool" || props.item.kind === "fileChange") && isLive(props.turn) ? props.item.turnId : undefined;
  return (
    <LiveTurn value={lone}>
    <div className={`${COLUMN} ${GAPS[props.gap]} ${gone ? "opacity-row-disabled" : ""} empty:p-0`} data-item={props.id}>
      {/* A row that throws while it's drawn leaves the rest of the thread standing (D490). */}
      <DrawBoundary summary={props.type === "item" && props.item.kind === "message" ? "This message couldn’t be shown" : "This part couldn’t be shown"}>
      {props.type === "setup" ? (
        <SetupRow keep={props.id} setup={props.setup} whole />
      ) : props.type === "marks" ? (
        <AnswerMarks id={props.item.id} text={props.item.text} drew={props.item.drew} time={props.item.sentAt} turn={props.turn} fork={fork} older={props.older} />
      ) : props.type === "work" ? (
        <>
          <WorkHeader turn={props.turn} work={props.work} fold={props.fold} toggleKey={props.toggleKey} waiting={props.waiting} open={props.open} onToggle={props.onToggle} />
          {props.refreshes && <RefreshesRow keep={`${props.id}:refreshes`} refreshes={props.refreshes} partial={props.partial} />}
        </>
      ) : props.type === "group" ? (
        <GroupLine {...props} />
      ) : props.item.kind === "switch" ? (
        <SwitchRow item={props.item} />
      ) : props.item.kind === "childAgent" ? (
        <SubagentRow items={(props.batch as (typeof props.item)[]) ?? [props.item]} />
      ) : props.item.kind === "board_line" ? (
        <BoardLineRow item={props.item} />
      ) : props.item.kind === "board" ? (
        <BoardRow item={props.item} />
      ) : props.item.kind === "offer" ? (
        <OfferRow items={(props.batch as (typeof props.item)[]) ?? [props.item]} />
      ) : props.item.kind === "overnight" ? (
        <OvernightRow item={props.item} />
      ) : props.item.kind === "peer" ? (
        <PeerRow item={props.item} />
      ) : props.item.kind === "shell" ? (
        <BangRow item={props.item} />
      ) : props.item.kind === "started" ? (
        <SideLine item={props.item} />
      ) : props.item.kind === "forked" ? (
        <ForkedLine item={props.item} />
      ) : props.pictures ? (
        <Pictures pictures={props.pictures} retry />
      ) : props.item.kind === "drawing" ? (
        <DrawingRow item={props.item} />
      ) : props.item.kind === "app" ? (
        <AppRow item={props.item} />
      ) : props.item.kind === "notice" && "why" in props.item ? (
        <FailedNotice item={props.item} turn={props.turn} />
      ) : (
        <Body
          item={props.item}
          turn={props.turn}
          step={props.step}
          dated={props.dated}
          older={props.older}
          under={props.under}
          results={props.results}
          used={props.used}
          actions={props.item.kind !== "message" || !props.item.final || props.actions === true}
          fork={fork}
          again={
            props.item.kind === "notice" && "plugin" in props.item && props.item.plugin ? (
              <RaiseAction to={{ feature: "mcp", target: props.item.plugin, accept: true }} done="Signed in">
                Sign in
              </RaiseAction>
            ) : (
              props.item.kind === "line" && props.item.reason === "stalled" && <GoOn turn={props.item.turnId} />
            )
          }
        />
      )}
      </DrawBoundary>
    </div>
    </LiveTurn>
  );
});
