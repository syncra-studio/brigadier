import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useSidebar } from "../components/sidebar";
import { nextProjectTint } from "../projects/new-project-page";
import type { Project } from "../projects/projects";
import type { Space } from "./space";

/*
 * State and tint lifecycle for the New project sidebar step mounted past the last space:
 * stays mounted briefly while sliding away, overrides frame-ground's data-tint on hover/pick,
 * and waits cleanly if onDone fires a moment before Rust pushes the new project into `spaces`.
 */

export function useNewProjectStep(projects: readonly Project[], spaces: readonly Space[], space: string, onSpace: (id: string) => void) {
  const { setTintOverride } = useSidebar();
  const [active, setActive] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [epoch, setEpoch] = useState(0);
  const [initialTint, setInitialTint] = useState(4);
  const [draftTint, setDraftTint] = useState<number | null>(null);
  const [waiting, setWaiting] = useState<string | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  const previousSpace = useRef(space);

  const nextTint = useMemo(() => nextProjectTint(projects), [projects]);
  const tint = draftTint ?? nextTint;

  // An external space change (search, Library, opening a thread in another project) closes New project.
  useEffect(() => {
    if (previousSpace.current !== space) {
      previousSpace.current = space;
      if (!waiting) setActive(false);
    }
  }, [space, waiting]);

  // If onDone ran right before the daemon pushed the newly created project, wait briefly so we never flash All.
  useEffect(() => {
    if (!waiting) return;
    if (spaces.some((each) => each.id === waiting)) {
      setWaiting(null);
      setActive(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setWaiting(null);
      setActive(false);
    }, 1500);
    return () => clearTimeout(timer);
  }, [waiting, spaces]);

  // Override the window frame-ground data-tint while New project is active, and restore it on leave/unmount.
  useEffect(() => {
    setTintOverride(active ? tint : null);
  }, [active, tint, setTintOverride]);
  useEffect(() => () => setTintOverride(null), [setTintOverride]);

  const open = useCallback(() => {
    setWaiting(null);
    if (!activeRef.current) {
      const fresh = nextProjectTint(projects);
      setInitialTint(fresh);
      setDraftTint(fresh);
      setEpoch((n) => n + 1);
      setMounted(true);
      setActive(true);
    }
  }, [projects]);

  const close = useCallback(() => {
    setWaiting(null);
    setActive(false);
  }, []);

  const finish = useCallback(
    (id: string) => {
      onSpace(id);
      if (spaces.some((each) => each.id === id)) {
        setWaiting(null);
        setActive(false);
      } else {
        setWaiting(id);
      }
    },
    [onSpace, spaces],
  );

  const settled = useCallback(() => {
    if (!activeRef.current) setMounted(false);
  }, []);

  return { active, activeRef, mounted, epoch, initialTint, nextTint, tint, setDraftTint, open, close, finish, settled };
}
