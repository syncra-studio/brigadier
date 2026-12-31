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
import { paneOf, type SplitNode } from "../../../shared/splits";
import { canSplit, fill, filled, isFull, join, splitOf, takeOut, titleOf } from "./layout";
import { SplitMap } from "./map";

const BESIDE: SplitNode = { dir: "row", of: ["a", "b"], sizes: [500, 500] };

/** The chats one can be shown beside: those its space lists, in no split yet. */
function useOthers(space: string, but?: string): Row[] {
  const rows = useSessionRows() ?? [];
  const { splits, ofRow, within } = useSpaces();
  return rows.filter((row) => row.id !== but && canSplit(row) && ofRow(row) === space && listedIn("space", row, within(row)) && !splitOf(splits, row.id)).sort(byLastSend);
}

function Choices({ rows, onPick }: { rows: Row[]; onPick: (id: string) => void }) {
  const projects = useProjects() ?? [];
  return rows.map((row) => {
    const project = projects.find((each) => each.id === row.project);
    return (
      <DropdownMenuItem key={row.id} onClick={() => onPick(row.id)}>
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
  return <Choices rows={rows} onPick={(id) => join(splits, space, id, beside)} />;
}

/** A tab's part in splits, in its menu: out of its strip, in a pane of its own beside its chat. */
export function TabSplitItem({ owner, tab }: { owner: string; tab: string }) {
  const { splits, ofRow } = useSpaces();
  const row = (useSessionRows() ?? []).find((each) => each.id === owner);
  if (!canSplit(row)) return null;
  const into = splitOf(splits, owner);
  return (
    <>
      <DropdownMenuItem disabled={isFull(into)} onClick={() => join(splits, ofRow(row), paneOf(owner, tab), owner)}>
        <SplitMap layout={BESIDE} on="b" />
        <span className="max-w-60 truncate">{into ? `Add to ${into.name ?? "the split"}` : `Open beside ${titleOf(row)}`}</span>
      </DropdownMenuItem>
      <DropdownMenuSeparator />
    </>
  );
}

/** A chat's own part in splits, in its menu: over the main area or out of its split, else beside the chat in front or one picked. */
export function SplitItems({ row }: { row: SessionRow }) {
  const { splits, ofRow } = useSpaces();
  const rows = useSessionRows() ?? [];
  const front = useChatInFront();
  const full = filled.use();
  const space = ofRow(row);
  const others = useOthers(space, row.id);
  if (!canSplit(row)) return null;
  const mine = splitOf(splits, row.id);
  if (mine) {
    const on = full === mine.id && front === row.id;
    return (
      <>
        <DropdownMenuItem onClick={() => fill(mine, row.id, !on)}>
          {on ? <SplitMap layout={mine.layout} on={row.id} /> : <Expand />}
          {on ? "Back to the split" : "Fill the main area"}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => takeOut(mine, row.id, front)}>
          <ArrowUpRight />
          Take out of the split
        </DropdownMenuItem>
      </>
    );
  }
  const beside = front !== row.id && rows.find((each) => each.id === front);
  if (beside && canSplit(beside) && ofRow(beside) === space) {
    const into = splitOf(splits, beside.id);
    return (
      <DropdownMenuItem disabled={isFull(into)} onClick={() => join(splits, space, row.id, beside.id)}>
        <SplitMap layout={BESIDE} on="b" />
        <span className="max-w-60 truncate">{into ? `Add to ${into.name ?? "the split"}` : `Open beside ${titleOf(beside)}`}</span>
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
        <Choices rows={others} onPick={(id) => join(splits, space, id, row.id)} />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}
