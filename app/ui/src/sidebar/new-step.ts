import { type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { useSidebar } from "../components/sidebar";
import { landing, nextProjectTint, useWarmProjects } from "../projects/adding";
import type { Project } from "../projects/projects";
import { useAddProject } from "../projects/store";
import { spring, SPRINGS } from "./motion";

/*
 * The page after the last space (aE7YA): mounted while it slides, it tints the window with the colour its chosen row
 * would take. Every door opens it (useAddProject); a project added from anywhere lands in its space: the name flies
 * from where its row was to the header, the list fades in under it, and its foot icon pops.
 */

export function useNewProjectStep(projects: readonly Project[], space: string, viewport: RefObject<HTMLElement | null>, track: RefObject<HTMLElement | null>) {
  const { setTintOverride, setOpen, setLibrary } = useSidebar();
  const [active, setActive] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [epoch, setEpoch] = useState(0);
  const [query, setQuery] = useState("");
  const [draftTint, setDraftTint] = useState<number | null>(null);
  // The space just added, its colour and rename under the header until Done or leaving it.
  const [tuning, setTuning] = useState<string | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  const previousSpace = useRef(space);
  useWarmProjects();

  const nextTint = useMemo(() => nextProjectTint(projects), [projects]);
  const tint = draftTint ?? nextTint;

  // Another space shown (a foot icon, search, the Library) closes the page.
  useEffect(() => {
    if (previousSpace.current === space) return;
    previousSpace.current = space;
    setActive(false);
    setTuning((was) => (was === space ? was : null));
  }, [space]);

  useEffect(() => {
    setTintOverride(active ? tint : null);
  }, [active, tint, setTintOverride]);
  useEffect(() => () => setTintOverride(null), [setTintOverride]);

  const open = useCallback((typed = "") => {
    if (activeRef.current && !typed) return;
    setQuery(typed);
    setDraftTint(null);
    setEpoch((n) => n + 1);
    setMounted(true);
    setActive(true);
  }, []);
  const close = useCallback(() => setActive(false), []);
  const settled = useCallback(() => {
    if (!activeRef.current) setMounted(false);
  }, []);

  // A door elsewhere: Home's picker, the menu, the Library's offer.
  const asked = useAddProject();
  const seen = useRef(asked.opening);
  useEffect(() => {
    if (asked.opening === seen.current) return;
    seen.current = asked.opening;
    setLibrary(false);
    setOpen(true);
    open(asked.query);
  }, [asked, open, setLibrary, setOpen]);

  return { active, activeRef, mounted, epoch, query, nextTint, tint, setDraftTint, tuning, setTuning, open, close, settled };
}

/**
 * Lands a project added from anywhere as a group in the space showing; called after useSpaceSwipe, so the strip is back
 * on its space before the name flies from the page to the group's header.
 */
export function useLanding(
  { active, close, tuning, setTuning }: Pick<ReturnType<typeof useNewProjectStep>, "active" | "close" | "tuning" | "setTuning">,
  space: string,
  viewport: RefObject<HTMLElement | null>,
  track: RefObject<HTMLElement | null>,
) {
  const landed = landing.use();
  useLayoutEffect(() => {
    const group = landed && viewport.current?.querySelector<HTMLElement>(`[data-space-id="${CSS.escape(space)}"] [data-group-id="${CSS.escape(landed.id)}"]`);
    // Till Rust puts it here, nothing to land on.
    if (!landed || !group) return;
    // First the page closes and the strip under the header shows; the name flies on the next render.
    if (active || (landed.fresh && tuning !== landed.id)) {
      if (landed.fresh) setTuning(landed.id);
      return close();
    }
    landing.set(null);
    const header = group.firstElementChild as HTMLElement;
    const how = spring(SPRINGS.space);
    group.scrollIntoView({ block: "nearest" });
    if (landed.from) {
      // The strip jumps there, as the name is what moves.
      for (const each of track.current?.getAnimations() ?? []) each.finish();
      const to = header.getBoundingClientRect();
      header.animate([{ translate: `${landed.from.left - to.left}px ${landed.from.top - to.top}px` }, { translate: "0" }], how);
      for (const each of group.querySelectorAll(":scope > :not(:first-child)"))
        each.animate([{ opacity: 0, translate: "0 10px" }, { opacity: 0, translate: "0 10px", offset: 0.35 }, { opacity: 1, translate: "0" }], how);
    } else header.animate([{ scale: 0.96, opacity: 0 }, { scale: 1, opacity: 1 }], how);
  });
}
