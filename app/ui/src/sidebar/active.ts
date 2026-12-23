import { useMemo } from "react";

import { type Project, view } from "../daemon";
import { type Shown, useLeaving, useProjects } from "../projects/projects";
import { ALL_SPACES, type Space } from "../../../shared/spaces";
import { keepLast, keepLeft, lastSpace, leftIn, spaceHere, spaceToAdd, useSpaceHere } from "./here";
import { draftPicks, draftSpace, type Spaces, useSpaces } from "./spaces";

/*
 * The window's space and the projects a chat may start in there: one rule for the shell, the project picker, ⌘K, New
 * chat and every door that reads them. Outside a render they read the shell's, as it last drew.
 */

/** The last of the user's own spaces this window showed, while it's there, else the first. */
const lastOf = (seen: Spaces): string => (seen.list.find((each) => each.id === lastSpace()) ?? seen.list[0]!).id;

/** The space showing: the new one being made, the one kept, All spaces while it's on, a project's kept from before spaces, else the last; never none. */
export function resolveSpace(kept: string | null, seen: Spaces, projects: readonly Project[] | undefined, draft: Space | null): string {
  if (kept !== null && draft?.id === kept) return kept;
  if (seen.list.some((each) => each.id === kept)) return kept!;
  if (kept === ALL_SPACES) return seen.all ? kept : lastOf(seen);
  const old = projects?.find((each) => each.id === kept);
  return old ? seen.ofProject(old) : seen.list[0]!.id;
}

type Inputs = { seen: Spaces; all: readonly Shown[] | undefined; leaving: ReadonlySet<string>; draft: Space | null; picks: readonly string[] };

/** Those a chat in `space` may be in: in its sidebar, none hidden or leaving; every space's on All spaces; a new space's, its picks. Undefined till the projects come. */
const projectsIn = ({ seen, all, leaving, draft, picks }: Inputs, space: string): Shown[] | undefined =>
  all?.filter((each) => !each.out_of_sidebar && !leaving.has(each.id) && (space === ALL_SPACES || (draft?.id === space ? picks.includes(each.id) : seen.ofProject(each) === space)));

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
  return useMemo(() => ({ space, of: draft?.id === space ? draft : space === ALL_SPACES ? seen.all : seen.list.find((each) => each.id === space), projects }), [space, draft, seen, projects]);
}

/** The shell keeps what it drew here, each draw. */
export function seeActive(space: string, seen: Spaces, all: readonly Shown[] | undefined, leaving: ReadonlySet<string>): void {
  // Only one kept as showing: not a stand-in while the lists load.
  if (spaceHere() === space && seen.list.some((each) => each.id === space)) keepLast(space);
  now = { space, seen, all, leaving, draft: draftSpace.get(), picks: draftPicks.get() };
}

/** The window's space as the shell last drew it, All spaces too. */
export const shownSpace = (): string => now?.space ?? activeSpace();

/** The space a project is in, as the shell last drew it. */
export function spaceOf(project: string): string | undefined {
  const own = now?.all?.find((each) => each.id === project);
  return own && now!.seen.ofProject(own);
}

/** The space new things go in, one of the user's own: the window's, the last one on All spaces; never none. */
export const activeSpace = (): string => (now ? (now.space === ALL_SPACES ? lastOf(now.seen) : now.space) : (spaceToAdd() ?? view.spaces?.[0]?.id ?? "main"));

/** The projects a chat may start in, in `space`: undefined till they come. */
export const projectsHere = (space = shownSpace()) => now && projectsIn(now, space);

const openChat = () => (window.location.hash.startsWith("#thread/") ? decodeURIComponent(window.location.hash.slice("#thread/".length)) : null);

/**
 * The project New chat takes in `space`: the one last picked there, No project too; none picked yet, the open chat's
 * while it's one of the space's. Only one still in the space's sidebar; till the projects come, the pick kept stands.
 */
export function spaceProject(space = shownSpace()): string | null {
  const picked = leftIn(space)?.project;
  if (picked === null) return null;
  const listed = projectsHere(space);
  if (!listed) return picked ?? null;
  const open = view.rows?.find((row) => row.id === openChat())?.project;
  return [picked, open].find((id) => id && listed.some((each) => each.id === id)) ?? null;
}

/** Keeps `project` as the one New chat takes in `space`, No project too; one not in its sidebar isn't kept. */
export function keepPick(project: string | null, space = shownSpace()): void {
  if (project === null || projectsHere(space)?.some((each) => each.id === project)) keepLeft(space, { project });
}
