import type { ReactElement, ReactNode } from "react";

import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { copyWithToast } from "../components/copy-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../components/menu";
import { RowAction } from "../components/row-action";
import { showToast } from "../components/toast";
import { ask, useOnline } from "../daemon";
import { Archive, Copy, DotsHorizontal, PauseCircle, Pencil, Pin, Play, PlayCircle, Plus, StopCircle, Trash, Unarchive, Unpin } from "../icons";
import { errorText, run as daemonRun } from "../onboarding/api";
import { archive, pin, restore } from "../sidebar/actions";
import { SCHEDULE_WORDS as W } from "../../../shared/scheduled";
import { askDelete } from "./delete";
import { openRun, openScheduled } from "./route";
import type { Brief, Ran } from "./state";
import { archiveSchedule, runSchedule, setScheduleOn } from "./store";

/** Takes it out of the list, with Undo. */
export function archiveWithUndo({ each, name }: Brief): void {
  archiveSchedule(each.id, true);
  showToast(`${name} archived. It won't run.`, { actions: [{ label: "Undo", run: () => archiveSchedule(each.id, false) }] });
}

function ScheduleItems({ brief }: { brief: Brief }) {
  const { each, busy } = brief;
  const online = useOnline();
  return (
    <>
      <DropdownMenuItem disabled={busy || !online} onClick={() => runSchedule(each.id)}>
        <PlayCircle />
        {W.runNow}
      </DropdownMenuItem>
      {!each.archived && (
        <DropdownMenuItem onClick={() => setScheduleOn(each.id, !each.on)}>
          {each.on ? <PauseCircle /> : <Play />}
          {each.on ? W.pause : W.resume}
        </DropdownMenuItem>
      )}
      <DropdownMenuItem onClick={() => openScheduled(each.id)}>
        <Pencil />
        {W.editItem}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem onClick={() => (each.archived ? archiveSchedule(each.id, false) : archiveWithUndo(brief))}>
        {each.archived ? <Unarchive /> : <Archive />}
        {each.archived ? "Restore" : "Archive"}
      </DropdownMenuItem>
      <DropdownMenuItem variant="destructive" onClick={() => askDelete({ schedule: each.id })}>
        <Trash />
        {W.delete}
      </DropdownMenuItem>
    </>
  );
}

export const stopRun = (chat: string) => void daemonRun(["stop", chat]).catch((cause) => showToast(errorText(cause), { tone: "error" }));

/** A run's own. `shared`: its chat is every run's, so what's done to the chat is said to be. */
function RunItems({ brief, ran, open }: { brief: Brief; ran: Ran; /** Shown already, in the tab it's listed in. */ open: boolean }) {
  const { each, busy } = brief;
  const { run, row, end } = ran;
  const online = useOnline();
  const going = end === "working" || end === "needs";
  const newest = brief.ran.find((one) => one.run.session === run.session) === ran;
  return (
    <>
      {row && (
        <>
          {!open && (
            <DropdownMenuItem onClick={() => openRun(row.id, newest ? undefined : run.turn)}>
              <Plus />
              {W.runNew}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onClick={() => pin(row, !row.pinned)}>
            {row.pinned ? <Unpin /> : <Pin />}
            {row.pinned ? "Unpin" : "Pin"}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
        </>
      )}
      {going && row ? (
        <DropdownMenuItem disabled={!online} onClick={() => stopRun(row.id)}>
          <StopCircle />
          {W.stopRun}
        </DropdownMenuItem>
      ) : (
        <DropdownMenuItem disabled={busy || !online} onClick={() => runSchedule(each.id)}>
          <PlayCircle />
          {W.runAgain}
        </DropdownMenuItem>
      )}
      {row && !going && (
        <DropdownMenuItem onClick={() => copyAnswer(row.id, run)}>
          <Copy />
          {W.copyAnswer}
        </DropdownMenuItem>
      )}
      <DropdownMenuSeparator />
      {row && (
        <DropdownMenuItem onClick={() => (row.archived ? restore(row) : archiveRun(row))}>
          {row.archived ? <Unarchive /> : <Archive />}
          {row.archived ? "Restore" : each.same ? "Archive its chat" : "Archive"}
        </DropdownMenuItem>
      )}
      <DropdownMenuItem variant="destructive" onClick={() => askDelete({ schedule: each.id, run: ran })}>
        <Trash />
        {row && each.same ? "Delete its chat" : W.delete}
      </DropdownMenuItem>
    </>
  );
}

export function archiveRun(row: NonNullable<Ran["row"]>): void {
  archive(row);
  showToast("Archived run", { actions: [{ label: "Undo", run: () => restore(row) }] });
}

/** Its whole answer, read from its chat: Rust keeps only the start of a long one. */
function copyAnswer(chat: string, { turn, said = "" }: Ran["run"]): void {
  ask({ op: "peek", session: chat }, (reply) => {
    const items: { kind: string; role?: string; turnId?: string; text?: string }[] = (reply.ok && reply.session?.items) || [];
    const text = items.findLast((item) => item.kind === "message" && item.role === "assistant" && item.text && (!turn || item.turnId === turn))?.text ?? (said.length < 400 ? said : "");
    if (text) void copyWithToast(text, "the answer");
    else showToast(said ? "Open the run to copy its answer" : "This run gave no answer", { tone: "error" });
  });
}

/** The menu's ⋯, always there. */
export const MenuButton = ({ name, children }: { name: string; children: ReactNode }) => (
  <DropdownMenu modal={false}>
    <DropdownMenuTrigger render={<RowAction thread aria-label={`${name} actions`} onClick={(event) => event.stopPropagation()} />}>
      <DotsHorizontal />
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" onClick={(event) => event.stopPropagation()}>
      {children}
    </DropdownMenuContent>
  </DropdownMenu>
);

/** A row that also opens its menu on a right-click. */
export const MenuArea = ({ render, items, children }: { render: ReactElement; items: ReactNode; children: ReactNode }) => (
  <ContextMenu>
    <ContextMenuTrigger render={render}>{children}</ContextMenuTrigger>
    <ContextMenuContent onClick={(event) => event.stopPropagation()}>{items}</ContextMenuContent>
  </ContextMenu>
);

export { RunItems, ScheduleItems };
