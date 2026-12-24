import { type ComponentType, type ReactNode, useContext } from "react";

import { ChevronRightAlt, Cursor, EditPencil, File, Folder, Globe, MagnifyingGlassSmSearch, Phone, RobotHead, Terminal, Tools, ToolsSkills } from "../../icons";
import type { IconProps } from "../../icons";
import type { StepKind } from "../../thread/item";
import { useKept } from "../../thread/kept";
import type { Surface } from "../../../../shared/live-work";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../collapsible";
import { cx } from "../cx";
import { LiveTurn, Swap, SwapIcon } from "./swap";

/** One 21px line of 60% words, 8 after its 16 icon, as wide as its words, cut at the column's edge. */
export const ROW = "flex w-fit max-w-full min-h-5.25 min-w-0 items-center gap-2 text-sm leading-5.25 text-row-foreground";
/** A row that opens: it turns white while hovered or focused. */
export const TOGGLE = "group cursor-pointer rounded-control text-start hover:text-foreground focus-visible:text-foreground focus-visible:focus-ring";
/** An opened group's or batch's rows: 12 under it and apart, each at its words' start, on a rule under its icon [D95]. */
export const STEPS = "ms-2 mt-3 flex min-w-0 flex-col gap-3 border-s border-divider ps-3.75 *:shrink-0";
/** What an opened row shows, under it. */
export const DETAIL = "flex min-w-0 flex-col gap-1 py-1 text-sm text-row-foreground";

/** A row's chevron: hidden until the row is hovered or focused; turned and kept while it's open. `small`: the turn's "Worked for" one, 12 (oRRjI). */
export function Chevron({ always = false, small = false }: { always?: boolean; small?: boolean }) {
  return (
    <ChevronRightAlt
      className={cx(
        "-ms-0.5 shrink-0 chevron-motion group-hover:text-foreground group-focus-visible:text-foreground group-aria-expanded:rotate-90",
        small ? "size-icon-xs" : "size-icon-sm",
        !always && "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 group-aria-expanded:opacity-100",
      )}
    />
  );
}

const ICONS: Record<StepKind, ComponentType<IconProps>> = {
  read: File,
  edit: EditPencil,
  list: Folder,
  search: MagnifyingGlassSmSearch,
  run: Terminal,
  web: Globe,
  agent: RobotHead,
  skill: ToolsSkills,
  other: Tools,
};

/** Work on screen, by where it is. */
export const SURFACE_ICONS: Record<Surface, ComponentType<IconProps>> = { browser: Globe, computer: Cursor, sim: Phone };

/** A step's icon, by its kind (or any icon). */
export function StepIcon({ kind, icon: Icon = ICONS[kind ?? "other"], live }: { kind?: StepKind; icon?: ComponentType<IconProps>; live?: boolean }) {
  return (
    <SwapIcon name={Icon} live={live}>
      <Icon className="size-4 shrink-0" />
    </SwapIcon>
  );
}

/**
 * "Read" in the row's colour, then its object ("blocks.ts") quieter, both white while the row is hovered. New live words come in
 * with a sweep; in the live line they take the old ones' place, wiped in where only the object is new, as the next file read.
 */
export function Words({ verb, object, live = false, counts = false, late }: { verb: string; object?: ReactNode; live?: boolean; /** The object counts up in place, with no new sweep. */ counts?: boolean; late?: boolean }) {
  const turn = useContext(LiveTurn);
  const name = counts ? verb : `${verb} ${String(object ?? "")}`;
  const words = (
    <span key={live ? name : undefined} data-shimmer={live ? "" : undefined} className={cx("min-w-0 truncate", live && "shimmer")}>
      {verb}
      {object && (
        <>
          {" "}
          <span className={cx(!live && "text-row-object group-hover:text-foreground group-focus-visible:text-foreground")}>{object}</span>
        </>
      )}
    </span>
  );
  if (turn === undefined) return words;
  return (
    <Swap turn={turn} slot="words" name={`${name}${live ? "…" : ""}`} live={live} late={late} wipe={(was) => live && String(was).endsWith("…") && String(was).startsWith(`${verb} `)}>
      {words}
    </Swap>
  );
}

/**
 * A row that opens to its detail when clicked (Enter or Space too), kept open or shut by `keep` while it
 * scrolls out of view. `trail` sits after the chevron and hides while the row is open.
 */
export function OpeningRow({ keep, children, detail, trail }: { keep: string; children: ReactNode; detail: ReactNode; trail?: ReactNode }) {
  const [open, setOpen] = useKept(keep);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="flex min-w-0 flex-col">
      <CollapsibleTrigger className={cx(ROW, TOGGLE)}>
        {children}
        <Chevron />
        {trail && <span className="ms-1 flex shrink-0 items-center gap-1.5 group-aria-expanded:hidden">{trail}</span>}
      </CollapsibleTrigger>
      {/* Base UI leaves a shut panel out of the page: a closed row costs one line. */}
      <CollapsibleContent>
        <div className={DETAIL}>{detail}</div>
      </CollapsibleContent>
    </Collapsible>
  );
}
