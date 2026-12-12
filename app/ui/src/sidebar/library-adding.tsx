import { type ComponentProps, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";

import { cx } from "../components/cx";
import { Kbd } from "../components/kbd";
import { useSidebar } from "../components/sidebar";
import { showToast } from "../components/toast";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { ArrowRight, Plus } from "../icons";
import { errorText } from "../onboarding/api";
import { shortPath } from "../onboarding/sources";
import { addAndLand, addCandidate, type Candidate, cloneDest, labelOf } from "../projects/adding";
import { CandidateIcon, ColourDots } from "../projects/next-space";
import { spring, SPRINGS } from "./motion";
import { ProjectBadge } from "./row";
import { ADD_WORDS } from "../../../shared/projects";

/*
 * The Library's projects not added yet, the last section of its list (aE7YA): the same rows the page after the last
 * space shows, found by the same search. + on a row adds it and stays; the chosen one's pane names it, tints the
 * window as it would be, and adds and opens on ↵.
 */

/** A small icon button with its tip above. */
export function CardButton({ tip, className, ...props }: ComponentProps<"button"> & { tip: string }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<button type="button" aria-label={tip} className={cx("flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-control text-faint-foreground hover:bg-fill hover:text-foreground focus-visible:focus-ring svg:size-icon-sm", className)} {...props} />} />
      <TooltipContent side="top">{tip}</TooltipContent>
    </Tooltip>
  );
}

/** Adds one not added yet: opened, it lands in its space; kept browsing, its row glides up into In the sidebar. */
export function useAddFromLibrary(list: RefObject<HTMLElement | null>, onClose: () => void, onAdded: (id: string) => void) {
  const glide = useRef<{ id: string; top: number } | null>(null);
  useLayoutEffect(() => {
    const row = glide.current && list.current?.querySelector(`[data-choose="${CSS.escape(glide.current.id)}"]`)?.closest("li");
    if (!row) return;
    row.animate([{ translate: `0 ${glide.current!.top - row.getBoundingClientRect().top}px` }, { translate: "0" }], spring(SPRINGS.row));
    glide.current = null;
  });
  return (each: Candidate, stay: boolean, look: { tint: number; name: string }) => {
    const name = look.name.trim() === each.name ? "" : look.name.trim();
    if (!stay) return void (onClose(), addAndLand(each, look.tint, undefined, name));
    const top = list.current?.querySelector(`[data-choose="${CSS.escape(each.key)}"]`)?.getBoundingClientRect().top ?? 0;
    void addCandidate(each, look.tint, name).then(
      (id) => id && ((glide.current = { id, top }), onAdded(id)),
      (cause: unknown) => showToast(errorText(cause), { tone: "error" }),
    );
  };
}

export function NotAddedSection({ items, chosen, onChoose, onStay }: { items: Candidate[]; chosen?: string; onChoose: (key: string) => void; onStay: (each: Candidate) => void }) {
  if (items.length === 0) return null;
  return (
    <section className="flex flex-col">
      <p className="px-2 pt-3 pb-1 text-2xs font-semibold text-faint-foreground">{ADD_WORDS.notAdded}</p>
      <ul className="flex flex-col gap-px">
        {items.map((each) => (
          <li key={each.key} className={cx("group/row flex h-row items-center rounded-control hover:bg-fill", each.key === chosen && "bg-fill")}>
            <button
              type="button"
              data-choose={each.key}
              aria-current={each.key === chosen || undefined}
              className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2.25 ps-2 pe-1 text-start text-label text-muted-foreground focus-visible:focus-ring"
              onClick={() => onChoose(each.key)}
            >
              <CandidateIcon candidate={each} />
              <span className="min-w-0 flex-1 truncate">{labelOf(each)}</span>
              <span className="shrink-0 text-2xs text-faint-foreground">{each.hint}</span>
            </button>
            <CardButton tip={ADD_WORDS.stay} className="me-1 opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100" onClick={() => onStay(each)}>
              <Plus />
            </CardButton>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The chosen one not added yet: its badge, its name to change in place, its colour, where it is or will be cloned. */
export type Look = { key: string; tint: number; name: string };

export function CandidateDetail({ candidate, look, offline, onLook, onAdd }: { candidate: Candidate; look: Look; offline: boolean; onLook: (look: Look) => void; onAdd: (stay: boolean) => void }) {
  const { setTintOverride, library } = useSidebar();
  const { tint, name } = look;
  const [hover, setHover] = useState<number | null>(null);
  // Mounted while the Library is closed too: it tints only while it shows.
  useEffect(() => setTintOverride(library ? (hover ?? tint) : null), [library, hover, tint, setTintOverride]);
  useEffect(() => () => setTintOverride(null), [setTintOverride]);
  const add = (stay: boolean) => !offline && onAdd(stay);
  const where = candidate.path ? [ADD_WORDS.livesIn, shortPath(candidate.path)] : [ADD_WORDS.fromGitHub, ADD_WORDS.clonedInto(candidate.repo!, cloneDest(candidate.repo!))];
  return (
    <div className="library-detail flex min-w-0 flex-1 flex-col p-2">
      <header className="flex h-9.5 shrink-0 items-center gap-2.25 px-2 text-sm font-semibold">
        <ProjectBadge name={name || candidate.name} icon={`tag:${hover ?? tint}`} size="size-5.5 text-badge" />
        <input
          value={name}
          spellCheck={false}
          aria-label="Name"
          onChange={(event) => onLook({ ...look, name: event.target.value })}
          onKeyDown={(event) => event.key === "Enter" && !event.nativeEvent.isComposing && (event.preventDefault(), add(false))}
          className="h-7 min-w-0 flex-1 rounded-control bg-transparent px-1 -ms-1 outline-none hover:bg-fill focus:bg-fill"
        />
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-4 px-2 pt-2">
        <ColourDots value={tint} onHover={setHover} onPick={(next) => onLook({ ...look, tint: next })} />
        <div className="flex flex-col gap-0.5 text-xs">
          <span className="text-faint-foreground">{where[0]}</span>
          <span className="break-all text-muted-foreground">{where[1]}</span>
        </div>
      </div>
      <button type="button" className="mb-1 cursor-pointer self-center rounded-control px-2 text-xs text-faint-foreground hover:text-foreground focus-visible:focus-ring" disabled={offline} onClick={() => add(true)}>
        {ADD_WORDS.stay}
      </button>
      <button
        type="button"
        disabled={offline}
        className="flex h-nav-row shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-control text-label text-link hover:bg-fill focus-visible:focus-ring disabled:opacity-disabled svg:size-icon-sm"
        onClick={() => add(false)}
      >
        {ADD_WORDS.open}
        <ArrowRight aria-hidden />
        <Kbd>↵</Kbd>
      </button>
    </div>
  );
}
