import { DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from "../components/menu";
import { type Row, useSessionRows } from "../daemon";
import { ArrowUpRight, Chat, Expand } from "../icons";
import { useProjects } from "../projects/projects";
import { useChatInFront } from "../shell/tab-strip";
import { ProjectBadge } from "../sidebar/row";
import { useSpaces } from "../sidebar/spaces";
import type { SessionRow } from "../sidebar/words";
import { listedIn } from "../../../shared/rows";
import { byLastSend } from "../../../shared/sidebar";
import { chatsOf, isGroup, paneOf, type Split, type SplitNode } from "../../../shared/splits";
import { ArrangeItems } from "./arrange";
import { canSplit, fill, filled, hasRoom, join, paneNow, splitOf, takeOut, titleOf } from "./layout";
import { SplitMap } from "./map";

const BESIDE: SplitNode = { dir: "row", of: ["a", "b"], sizes: [500, 500] };

/** The chats one can be shown beside: those its space lists, in no group yet. */
function useOthers(space: string, but?: string): Row[] {
  const rows = useSessionRows() ?? [];
  const { splits, ofRow, within } = useSpaces();
  return rows.filter((row) => row.id !== but && canSplit(row) && ofRow(row) === space && listedIn("space", row, within(row)) && !splits.some((split) => isGroup(split) && chatsOf(split).includes(row.id))).sort(byLastSend);
}

function Choices({ rows, fits, onPick }: { rows: Row[]; fits: (id: string) => boolean; onPick: (id: string) => void }) {
  const projects = useProjects() ?? [];
  return rows.map((row) => {
    const project = projects.find((each) => each.id === row.project);
    return (
      <DropdownMenuItem key={row.id} disabled={!fits(row.id)} onClick={() => onPick(row.id)}>
        {project ? <ProjectBadge id={project.id} name={project.name} icon={project.icon} colour={project.colour} /> : <Chat />}
        <span className="max-w-60 truncate">{titleOf(row)}</span>
      </DropdownMenuItem>
    );
  });
}

/** A split's + menu: one more chat of its space beside those there. */
export function AddItems({ space, beside }: { space: string; beside: string }) {
  const { splits } = useSpaces();
  const rows = useOthers(space);
  if (!rows.length) return <DropdownMenuItem disabled>No other chats here</DropdownMenuItem>;
  return <Choices rows={rows} fits={(id) => hasRoom(splits, id, beside)} onPick={(id) => join(splits, space, id, beside)} />;
}

/** Over the main area or back from it, and out: `on`, the pane that fills it now. */
function PartItems({ split, on, onFill, onOut }: { split: Split; on: string | undefined; onFill: (on: boolean) => void; onOut: () => void }) {
  return (
    <>
      <DropdownMenuItem onClick={() => onFill(!on)}>
        {on ? <SplitMap layout={split.layout} on={on} /> : <Expand />}
        {on ? "Back to the split" : "Fill the main area"}
      </DropdownMenuItem>
      <DropdownMenuItem onClick={onOut}>
        <ArrowUpRight />
        Take out of the split
      </DropdownMenuItem>
    </>
  );
}

/** A tab's part in splits, in its menu: joined with its chat, beside it; joined, over the main area or a plain one again. */
export function TabSplitItem({ owner, tab }: { owner: string; tab: string }) {
  const { splits, ofRow } = useSpaces();
  const row = (useSessionRows() ?? []).find((each) => each.id === owner);
  const front = useChatInFront();
  const full = filled.use();
  if (!canSplit(row)) return null;
  const pane = paneOf(owner, tab);
  const mine = splitOf(splits, pane);
  const used = front === owner && paneNow(owner) === pane;
  return (
    <>
      {mine ? (
        <>
          {!isGroup(mine) && <ArrangeItems split={mine} />}
          <PartItems split={mine} on={used && full?.split === mine.id && full.part ? pane : undefined} onFill={(on) => fill(mine, pane, on, true)} onOut={() => takeOut(mine, pane, used ? pane : null)} />
        </>
      ) : (
        <DropdownMenuItem disabled={!hasRoom(splits, pane, owner)} onClick={() => join(splits, ofRow(row), pane, owner)}>
          <SplitMap layout={BESIDE} on="b" />
          <span className="max-w-60 truncate">{`Open beside ${titleOf(row)}`}</span>
        </DropdownMenuItem>
      )}
      <DropdownMenuSeparator />
    </>
  );
}

/** A chat's own part in splits, in its menu: over the main area or out of its group, else beside the chat in front or one picked. */
export function SplitItems({ row }: { row: SessionRow }) {
  const { splits, ofRow } = useSpaces();
  const rows = useSessionRows() ?? [];
  const front = useChatInFront();
  const full = filled.use();
  const space = ofRow(row);
  const others = useOthers(space, row.id);
  if (!canSplit(row)) return null;
  const mine = splitOf(splits, row.id);
  if (mine && isGroup(mine)) return <PartItems split={mine} on={full?.split === mine.id && front === row.id ? row.id : undefined} onFill={(on) => fill(mine, paneNow(row.id), on)} onOut={() => takeOut(mine, row.id, front)} />;
  const beside = front !== row.id && rows.find((each) => each.id === front);
  if (beside && canSplit(beside) && ofRow(beside) === space) {
    const into = splitOf(splits, beside.id);
    return (
      <DropdownMenuItem disabled={!hasRoom(splits, row.id, beside.id)} onClick={() => join(splits, space, row.id, beside.id)}>
        <SplitMap layout={BESIDE} on="b" />
        <span className="max-w-60 truncate">{into && isGroup(into) ? `Add to ${into.name ?? "the split"}` : `Open beside ${titleOf(beside)}`}</span>
      </DropdownMenuItem>
    );
  }
  if (!others.length) return null;
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <SplitMap layout={BESIDE} on="b" />
        Open side by side with
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        <Choices rows={others} fits={(id) => hasRoom(splits, id, row.id)} onPick={(id) => join(splits, space, id, row.id)} />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}
