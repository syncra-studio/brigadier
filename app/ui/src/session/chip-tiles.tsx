import { PickTile } from "../browser/pick-tile";
import { AgentChipTile } from "../landing/agent-chip";
import { type Chip, dropChips } from "../panel/chips";
import { CommentChip } from "../review/comments";
import { pickNumber } from "../../../shared/chips";

/** A page pick's crop shows on its own tile, not again in the files' row. */
export const pickedFiles = (chips: readonly Chip[]) => new Set(chips.flatMap((chip) => (chip.kind === "pick" ? [chip.pick.attachment] : [])));

/** What waits above session `id`'s field for the agent, each its tile: a Fix or Resolve, a page pick, a diff comment. */
export function ChipTiles({ id, chips, files }: { id: string; chips: readonly Chip[]; files: { attachments: ReadonlyMap<string, { url?: string | undefined }>; remove: (id: string) => void } }) {
  if (chips.length === 0) return null;
  return (
    <div data-slot="composer-attachments" className="flex w-full flex-wrap items-end gap-2 px-1 pt-1 pb-1.5">
      {chips.map((chip) =>
        chip.kind === "agent" ? (
          <AgentChipTile key={chip.id} chip={chip.chip} onRemove={() => dropChips(id, [chip.id])} />
        ) : chip.kind === "pick" ? (
          <PickTile
            key={chip.id}
            pick={chip.pick}
            number={pickNumber(chips, chip.id)}
            url={files.attachments.get(chip.pick.attachment)?.url}
            // Its crop goes with it.
            onRemove={() => {
              dropChips(id, [chip.id]);
              files.remove(chip.pick.attachment);
            }}
          />
        ) : (
          <CommentChip key={chip.id} comment={chip.comment} onRemove={() => dropChips(id, [chip.id])} />
        ),
      )}
    </div>
  );
}
