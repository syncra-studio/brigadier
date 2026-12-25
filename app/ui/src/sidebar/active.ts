import { useMemo } from "react";

import { type Project, view } from "../daemon";
import { type Shown, useLeaving, useProjects } from "../projects/projects";
import type { Space } from "../../../shared/spaces";
import { keepLeft, leftIn, spaceHere, useSpaceHere } from "./here";
import { draftPicks, draftSpace, type Spaces, useSpaces } from "./spaces";

/*
 * The window's space and the projects a chat may start in there: one rule for the shell, the project picker, ⌘K, New
 * chat and every door that reads them. Outside a render they read the shell's, as it last drew.
 */

/** The space showing: the new one being made, the one kept, a project's kept from before spaces, else the first; never none. */
export function resolveSpace(kept: string | null, seen: Spaces, projects: readonly Project[] | undefined, draft: Space | null): string {
  if (kept !== null && draft?.id === kept) return kept;
  if (seen.list.some((each) => each.id === kept)) return kept!;
  const old = projects?.find((each) => each.id === kept);
  return old ? seen.ofProject(old) : seen.list[0]!.id;
}

type Inputs = { seen: Spaces; all: readonly Shown[] | undefined; leaving: ReadonlySet<string>; draft: Space | null; picks: readonly string[] };

/** Those a chat in `space` may be in: in its sidebar, none hidden or leaving; a new space's, its picks. Undefined till the projects come. */
const projectsIn = ({ seen, all, leaving, draft, picks }: Inputs, space: string): Shown[] | undefined =>
  all?.filter((each) => !each.out_of_sidebar && !leaving.has(each.id) && (draft?.id === space ? picks.includes(each.id) : seen.ofProject(each) === space));

export type Active = { space: string; /** Its record; none for a new one not named yet. */ of: Space | undefined; projects: Shown[] | undefined };

let now: (Inputs & { space: string }) | undefined;

/** The window's space and its projects; the shell's draw is the one the rest read outside a render. */
export function useActiveSpace(): Active {
  const kept = useSpaceHere();
  const seen = useSpaces();
  const all = useProjects();
  const leaving = useLeaving();
  const draft = draftSpace.use();
  const picks = draftPicks.use();
  const space = resolveSpace(kept, seen, all, draft);
  // The same projects in the same places are the same list, however often the projects are read again.
  const ids = all ? all.map((each) => `${each.id}:${each.space}:${each.out_of_sidebar}`).join() : null;
  const projects = useMemo(() => projectsIn({ seen, all, leaving, draft, picks }, space), [ids, space, seen, leaving, draft, picks]);
  return useMemo(() => ({ space, of: draft?.id === space ? draft : seen.list.find((each) => each.id === space), projects }), [space, draft, seen, projects]);
}

/** The shell keeps what it drew here, each draw. */
export function seeActive(space: string, seen: Spaces, all: readonly Shown[] | undefined, leaving: ReadonlySet<string>): void {
  now = { space, seen, all, leaving, draft: draftSpace.get(), picks: draftPicks.get() };
}

/** The window's space as the shell last drew it, where new things go; never none. */
export const activeSpace = (): string => now?.space ?? spaceHere() ?? view.spaces?.[0]?.id ?? "main";

/** The space a project is in, as the shell last drew it. */
export function spaceOf(project: string): string | undefined {
  const own = now?.all?.find((each) => each.id === project);
  return own && now!.seen.ofProject(own);
}

/** The projects a chat may start in, in `space`: undefined till they come. */
export const projectsHere = (space = activeSpace()) => now && projectsIn(now, space);

const openChat = () => (window.location.hash.startsWith("#thread/") ? decodeURIComponent(window.location.hash.slice("#thread/".length)) : null);

/**
 * The project New chat takes in `space`: the one last picked there, No project too; none picked yet, the open chat's
 * while it's one of the space's. Only one still in the space's sidebar; till the projects come, the pick kept stands.
 */
export function spaceProject(space = activeSpace()): string | null {
  const picked = leftIn(space)?.project;
  if (picked === null) return null;
  const listed = projectsHere(space);
  if (!listed) return picked ?? null;
  const open = view.rows?.find((row) => row.id === openChat())?.project;
  return [picked, open].find((id) => id && listed.some((each) => each.id === id)) ?? null;
}

/** Keeps `project` as the one New chat takes in `space`, No project too; one not in its sidebar isn't kept. */
export function keepPick(project: string | null, space = activeSpace()): void {
  if (project === null || projectsHere(space)?.some((each) => each.id === project)) keepLeft(space, { project });
}
