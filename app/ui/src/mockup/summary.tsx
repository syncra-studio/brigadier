// The summary card's Mockups: each round of designs in the chat, the newest first, and the way back to its cards there.
import { type ReactElement, useMemo, useRef, useSyncExternalStore } from "react";

import { featureId, features } from "../../../shared/board";
import { type Board, type BoardFrame, directionsOf, isDrawn } from "../../../shared/mockup";
import { roundHead, roundsShown, stillOf } from "../../../shared/rounds";
import type { Session } from "../../../shared/thread";
import { useNow } from "../accounts/api";
import { cx } from "../components/cx";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { threadSource } from "../daemon";
import { Grid, SidebarSpinner } from "../icons";
import { CardSection } from "../panel/card";
import { Line, Rows } from "../panel/source/rows";
import { age } from "../pull-requests/row-menu";
import { closeFloating } from "../shell/summary-pane";
import { showRow } from "../thread/place";
import { useWholeBoard } from "./board";
import { useNearest } from "./round-cards";

/** A round's cards, at row `n` of the chat. `designs`: those with a picture. `face`: the one that stands for it, the one gone on with. */
type Place = { key: string; n: number; head: ReturnType<typeof roundHead>; at: number; drawn: boolean; phone: boolean; designs: BoardFrame[]; face?: BoardFrame };

function placesOf(board: Board | null, rows: Session["places"]): Place[] {
  const sets = new Map(features(board).map((set) => [featureId(set), set]));
  return (rows ?? []).toReversed().flatMap(({ feature, round, n }) => {
    const set = sets.get(feature);
    if (!set || !roundsShown(set).includes(round)) return [];
    const designs = directionsOf(set, round).filter(stillOf);
    // What a later round was drawn from was gone on with too.
    const chosen = designs.find(({ id }) => id === set.picked) ?? designs.find(({ id }) => set.frames.some(({ from }) => from === id));
    const at = set.rounds?.find((each) => each.round === round)?.at ?? 0;
    return [{ key: `${feature}:${round}`, n, head: roundHead(set, round), at, drawn: isDrawn(set, round), phone: set.screen === "phone", designs, face: chosen ?? designs[1] ?? designs[0] }];
  });
}

/** A round's picture, small; with none yet, that it's drawn. */
function Face({ place: { face, drawn } }: { place: Place }) {
  if (face) return <img src={stillOf(face)} alt="" draggable={false} decoding="async" className="absolute inset-0 size-full object-cover object-top" />;
  const Icon = drawn ? SidebarSpinner : Grid;
  return <span className="absolute inset-0 flex items-center justify-center text-muted-foreground"><Icon aria-hidden className={cx("size-icon-xs", drawn && "motion-safe:animate-row-spin")} /></span>;
}

/** What a round holds, large, beside the card while it's pointed at. */
function Peek({ place, ago, children }: { place: Place; ago: string; children: ReactElement }) {
  const pressed = useRef<HTMLButtonElement>(null);
  // Beside the whole card, level with what's pointed at: it covers none of the others.
  const anchor = useMemo(() => ({
    getBoundingClientRect: () => {
      const row = pressed.current!.getBoundingClientRect(), card = pressed.current!.closest('[data-slot="summary"]')?.getBoundingClientRect() ?? row;
      return new DOMRect(card.left, row.top, card.width, row.height);
    },
  }), []);
  const { designs, head } = place;
  const size = place.phone ? "h-45 w-21" : designs.length > 1 ? "h-21 w-33" : "h-42 w-67";
  return (
    <Tooltip>
      <TooltipTrigger ref={pressed} render={children} />
      <TooltipContent side="left" align="start" anchor={anchor} sideOffset={8} className="max-w-available! flex-col rounded-surface! p-2.5!">
        {designs.length > 0 && (
          <span className="flex flex-wrap gap-2">
            {designs.map((design) => (
              <span key={design.id} className={cx("relative block shrink-0 overflow-clip rounded-sm bg-code-card ring-1 ring-popover-edge", size)}>
                <img src={stillOf(design)} alt="" className="absolute inset-0 size-full object-cover object-top" />
              </span>
            ))}
          </span>
        )}
        <span className="flex w-full gap-1 px-0.5 whitespace-nowrap">
          <span className="max-w-67 truncate font-medium">{head.title}</span>
          {head.rest && <span className="text-muted-foreground">· {head.rest}</span>}
          <span className="ms-auto ps-3 text-muted-foreground">{ago}</span>
        </span>
      </TooltipContent>
    </Tooltip>
  );
}

/** Folded, its title's line has a picture for each of the newest rounds; opened, the same with names. None while there's no round. */
export function MockupsCard({ owner }: { owner: string }) {
  const board = useWholeBoard(owner);
  const rows = useSyncExternalStore(threadSource.subscribe, () => {
    const session = threadSource.get();
    return session?.id === owner ? session.places : undefined;
  });
  const places = useMemo(() => placesOf(board, rows), [board, rows]);
  const here = useNearest(owner);
  const now = useNow();
  if (!places.length) return null;
  const go = ({ n }: Place) => {
    closeFloating(owner);
    showRow(owner, n);
  };
  const ago = ({ at, drawn }: Place) => (drawn ? "Drawing" : at ? age(at, now) : "");
  return (
    <CardSection
      title="Mockups"
      fold="mockups"
      startsFolded
      count={places.length}
      end={(folded) => folded && (
        <span className="flex items-center gap-1 pe-1">
          {places.slice(0, 5).map((place) => (
            <Peek key={place.key} place={place} ago={ago(place)}>
              <button type="button" aria-label={`Go to ${place.head.label}`} aria-current={place.key === here || undefined} onClick={() => go(place)} className={cx("relative block h-4.5 w-6.5 shrink-0 cursor-pointer overflow-clip rounded-xs bg-code-card transition focus-visible:focus-ring focus-visible:outline-offset-1", place.key === here ? "ring-2 ring-foreground" : "ring-1 ring-popover-edge hover:ring-muted-foreground")}>
                <Face place={place} />
              </button>
            </Peek>
          ))}
        </span>
      )}
    >
      <Rows items={places}>
        {(place) => (
          <Line key={place.key} icon={<span className="relative block h-3.5 w-5 overflow-clip rounded-xs"><Face place={place} /></span>} title={place.head.label} end={ago(place)} onClick={() => go(place)} className={cx(place.key === here && "bg-fill")}>
            {/* A long title never cuts off which round it is. */}
            <span className="flex gap-1"><span className="truncate">{place.head.title}</span>{place.head.rest && <span className="shrink-0 text-muted-foreground">{place.head.rest}</span>}</span>
          </Line>
        )}
      </Rows>
    </CardSection>
  );
}
