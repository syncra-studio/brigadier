import { Tile, TileRemove } from "../components/composer/attachments";
import type { PagePick } from "../../../shared/chips";

/**
 * A page pick waiting above the composer: its crop numbered as its pin on the page, its note, and its short name. Its
 * crop is the attachment it carries, which shows here and nowhere else in the row; a crop that couldn't attach says why.
 */
export function PickTile({ pick, number, url, error, onRemove }: { pick: PagePick; number: number; url: string | undefined; /** Why its crop couldn't attach. */ error: string | undefined; onRemove: () => void }) {
  return (
    <Tile
      slot="composer-pick"
      hint={error ?? pick.text}
      invalid={error !== undefined}
      icon={
        <span className="relative size-full">
          {url && <img src={url} alt="" draggable={false} className="size-full rounded-icon-button object-cover" />}
          <span className="absolute -start-1 -top-1 flex size-4 items-center justify-center rounded-mockup-pin bg-mockup-pin text-2xs leading-none font-bold text-primary shadow-mockup-pin">{number}</span>
        </span>
      }
      title={pick.note || <span className="text-muted-foreground">{pick.designChanges?.length ? `${pick.designChanges.length} design ${pick.designChanges.length === 1 ? "change" : "changes"}` : "No note"}</span>}
      detail={error ?? <span className="font-mono">{pick.label}</span>}
      remove={<TileRemove label={`Remove pick ${number}`} onClick={onRemove} />}
    />
  );
}
