// The sidebar's projection, the same in both apps: which space each project and chat is in, and a space's slide laid out
// (pinned, folders, groups, the Inbox view's sections, Snoozed), with the marks, tints and words around them. Rust keeps
// the spaces and folders (spaces.ts); these only lay out what it sends. Pure: each app draws the result its own way.
import { hasBackground, hueOf, listedIn, needsYou, type Mark, type Project, type Row } from "./rows";
import type { Folder, Space } from "./spaces";
import type { Session } from "./thread";

/** A chat as far as the sidebar's layout goes. */
export type SideRow = Pick<Row, "id" | "project" | "sent" | "mark" | "schedule"> & Partial<Pick<Row, "placed" | "pinned" | "snoozed" | "within" | "space" | "scheduling">> & {
  /** The mark the open chat's icon shows where it's ahead of its row's (`standsAt`): its section goes by it. */
  stands?: Mark;
};
/** A project as far as the sidebar's layout goes. */
export type SideProject = Pick<Project, "id" | "name"> & Partial<Pick<Project, "pinned" | "folded" | "space" | "out_of_sidebar">>;

// A drag's place, else the last send; pinned chats by their pin, which a drag sets too.
export const placeOf = (row: Pick<SideRow, "placed" | "sent">) => row.placed ?? row.sent;
export const byLastSend = <R extends Pick<SideRow, "id" | "placed" | "sent">>(a: R, b: R) => placeOf(b) - placeOf(a) || b.id.localeCompare(a.id);
export const byPin = <R extends Pick<SideRow, "id" | "placed" | "sent" | "pinned">>(a: R, b: R) => b.pinned! - a.pinned! || byLastSend(a, b);

/** A list's chat, or a folder with what's in it (`rows`: every chat inside, however deep). */
export type Entry<R> = { row: R; folder?: undefined } | { folder: Folder; entries: Entry<R>[]; rows: R[]; row?: undefined };
export type FolderEntry<R> = Extract<Entry<R>, { folder: Folder }>;

const keyOf = <R extends SideRow>(entry: Entry<R>) => (entry.folder ? entry.folder.place : placeOf(entry.row));
const deep = <R>(entries: Entry<R>[]): R[] => entries.flatMap((each) => (each.folder ? each.rows : [each.row]));

/** A space's `rows` in its `folders`, nested, each level newest first; at the top, the folders and the rows in none. */
export function nest<R extends SideRow>(rows: R[], folders: Folder[], within: (row: R) => string | null): Entry<R>[] {
  const ids = new Set(folders.map((each) => each.id));
  const at = (id: string | null | undefined) => (id && ids.has(id) ? id : null);
  const level = (parent: string | null): Entry<R>[] =>
    [
      ...folders.filter((each) => at(each.parent) === parent).map((folder): Entry<R> => {
        const entries = level(folder.id);
        return { folder, entries, rows: deep(entries).sort(byLastSend) };
      }),
      ...rows.filter((row) => at(within(row)) === parent).map((row): Entry<R> => ({ row })),
    ].sort((a, b) => keyOf(b) - keyOf(a));
  return level(null);
}

/** `entries` without their pinned folders, however deep: those go to `out`, for the pinned section. */
export function pluck<R extends SideRow>(entries: Entry<R>[], out: FolderEntry<R>[]): Entry<R>[] {
  return entries.flatMap((each): Entry<R>[] => {
    if (!each.folder) return [each];
    const inner = pluck(each.entries, out);
    const kept = { ...each, entries: inner, rows: deep(inner).sort(byLastSend) };
    if (!each.folder.pinned) return [kept];
    out.push(kept);
    return [];
  });
}

/** The chats showing, top to bottom: an open folder's, and of a closed one only the open chat. */
export const visible = <R extends SideRow>(entries: Entry<R>[], active: string | null): R[] =>
  entries.flatMap((each) => (!each.folder ? [each.row] : each.folder.open ? visible(each.entries, active) : each.rows.filter((row) => row.id === active)));

/** What's hidden in a closed folder or group, rolled into one mark: the first that needs you, failed, runs or is new. */
export function rolledMark<R extends Pick<SideRow, "id" | "mark">>(rows: readonly R[], active: string | null): { top: R; hidden: number } | null {
  const hidden = rows.filter((each) => each.id !== active);
  const top = (["needs", "amber", "working", "unread"] as const).map((mark) => hidden.find((each) => each.mark === mark)).find(Boolean);
  return top ? { top, hidden: hidden.length } : null;
}

/** How many of a group's chats show before "N more". */
export const GROUP_FIRST = 5;

/** A group: a project's, or (`project` null) the space's Chats; `key` its own, as "N more" knows it. */
export type Laid<R, P> = { key: string; project: P | null; rows: R[]; shown: R[]; more: number; open: boolean };

/** A group's chats showing: open, the first five (and the open one) unless "N more" was pressed; closed, the open chat only. */
export function layGroup<R extends SideRow, P>(key: string, project: P | null, rows: R[], open: boolean, active: string | null, more: readonly string[]): Laid<R, P> {
  const shown = rows.filter((each, at) => each.id === active || (open && (at < GROUP_FIRST || more.includes(key))));
  return { key, project, rows, open, shown, more: open ? rows.length - shown.length : 0 };
}

/** One slide of the sidebar: a space, the projects shown in it and its chats. */
export type Slide<R, P> = { id: string; space?: Space; projects?: P[]; rows: R[] };
/** What a slide's layout reads of where things are: the folders (a live one's `open` as this window has it), a chat's folder, a project's group closed; `hides`, an app whose Scheduled folder can be hidden. */
export type Seen<R, P> = { folders: Folder[]; within: (row: R) => string | null; folded: (project: P) => boolean; hides?: boolean };

/** One of a space's pinned, by its pin's order (`key`, high first). */
export type Pinned<R, P> = { id: string; key: number } & ({ row: R } | { group: Laid<R, P> } | { folder: FolderEntry<R> });
export type Lay<R, P> = { pinned: Pinned<R, P>[]; sections: [string, R[]][]; folders: FolderEntry<R>[]; groups: Laid<R, P>[]; order: R[]; snoozed: R[] };

/** The Inbox view's sections, by where the chats stand. */
export const SECTIONS = { needs: "Needs you", working: "Working", quiet: "Recents", snoozed: "Snoozed" } as const;

/** A folder of a space's slide: one tied to a project out of the sidebar stays out with it. */
const ownedBy = <R, P extends SideProject>(slide: Slide<R, P>, folder: Folder) =>
  folder.space === slide.id && (!folder.project || Boolean(slide.projects?.some((project) => project.id === folder.project)));

/**
 * A slide's sorted parts and its keyboard order, top to bottom as drawn: its pinned (chats, whole projects and folders),
 * its folders, then the rest of its chats as its view has them (the Inbox view by what needs you, what works and Recents, or
 * the Projects view with Chats and each project a group), Snoozed at the foot.
 */
export function lay<R extends SideRow, P extends SideProject>(each: Slide<R, P>, active: string | null, more: readonly string[], seen: Seen<R, P>): Lay<R, P> {
  const sorted = [...each.rows].sort(byLastSend);
  // In the Projects view a waiting run stays in the Scheduled folder, unless that's hidden (on the phone) or it's in a folder of its own.
  const inScheduled = (row: R) => each.space?.view === "projects" && row.schedule && !seen.within(row) && !(seen.hides && each.space.hidden_live?.includes("runs"));
  const unpinned = sorted.filter((row) => !row.pinned && !inScheduled(row));
  // A snoozed chat waits in Snoozed, the soonest back first; a pinned one stays pinned.
  const snoozed = unpinned.filter((row) => row.snoozed).sort((a, b) => a.snoozed! - b.snoozed!);
  const rest = unpinned.filter((row) => !row.snoozed);
  // Every folder stands at the space's top, a pinned one, however deep, among the pinned; what's below has the chats in none.
  const own = seen.folders.filter((folder) => ownedBy(each, folder));
  const pinnedFolders: FolderEntry<R>[] = [];
  const top = pluck(nest(rest, own, seen.within), pinnedFolders);
  const folders = top.flatMap((entry) => (entry.folder ? [entry] : []));
  const outside = top.flatMap((entry) => (entry.folder ? [] : [entry.row]));
  const group = (key: string, project: P | null, open: boolean) => layGroup(key, project, outside.filter((row) => row.project === (project?.id ?? null)), open, active, more);
  const projects = (each.projects ?? []).map((project) => group(project.id, project, !seen.folded(project)));
  const pinned: Pinned<R, P>[] = [
    ...sorted.filter((row) => row.pinned).map((row) => ({ id: row.id, key: row.pinned!, row })),
    ...projects.filter((laid) => laid.project!.pinned).map((laid) => ({ id: laid.key, key: laid.project!.pinned!, group: laid })),
    ...pinnedFolders.map((folder) => ({ id: folder.folder.id, key: folder.folder.pinned!, folder })),
  ].sort((a, b) => b.key - a.key);
  const first = pinned.flatMap((item) => ("row" in item ? [item.row] : "group" in item ? item.group.shown : visible([item.folder], active)));
  const loose = group(`chats:${each.id}`, null, !each.space?.folded);
  let groups = [...(loose.rows.length > 0 ? [loose] : []), ...projects.filter((laid) => !laid.project!.pinned)];
  let sections: [string, R[]][] = [];
  if (each.space?.view !== "projects") {
    // A project still being added shows what it's doing; the chats of the others go by where they stand.
    groups = groups.filter((laid) => (laid.project as { pending?: unknown } | null)?.pending);
    const listed = outside.filter((row) => !projects.some((laid) => laid.project!.pinned && laid.key === row.project));
    const under = (row: R) => {
      const mark = row.stands === undefined ? row.mark : row.stands;
      return needsYou({ mark }) ? SECTIONS.needs : mark === "working" ? SECTIONS.working : SECTIONS.quiet;
    };
    sections = [SECTIONS.needs, SECTIONS.working, SECTIONS.quiet].map((title): [string, R[]] => [title, listed.filter((row) => under(row) === title)]);
  }
  return { sections, snoozed, pinned, folders, groups, order: [...first, ...visible(folders, active), ...sections.flatMap(([, rows]) => rows), ...groups.flatMap((laid) => laid.shown), ...snoozed] };
}

/**
 * Where a project shows, or a chat (its project's space, a loose chat's own): its space while that's in `list`, else the
 * first. `at` and `moved` are changes shown before Rust's answer: a project's or chat's new space, a deleted space's heir.
 */
export function placing<P extends Pick<SideProject, "id" | "space">>(list: readonly Pick<Space, "id">[], projects: readonly P[] | undefined, at: Record<string, string> = {}, moved: Record<string, string> = {}) {
  const ids = new Set(list.map((each) => each.id));
  const settle = (id: string | undefined) => {
    const to = id && (moved[id] ?? id);
    return to && ids.has(to) ? to : list[0]!.id;
  };
  const byId = new Map(projects?.map((each) => [each.id, each]));
  const ofProject = (project: Pick<SideProject, "id" | "space">) => settle(at[project.id] ?? project.space);
  const ofRow = (row: Pick<SideRow, "id" | "project" | "space">) => {
    const project = row.project ? byId.get(row.project) : undefined;
    return project ? ofProject(project) : settle(at[row.id] ?? row.space);
  };
  return { ofProject, ofRow };
}

/**
 * The user's spaces as slides: each with its projects in the sidebar (none taken out of it) and its chats, a run waiting
 * on you too in the Inbox view. `rows` are the live ones the sidebar lists.
 */
export function spaceSlides<R extends SideRow, P extends SideProject>(
  list: readonly Space[],
  rows: readonly R[],
  projects: readonly P[],
  seen: { ofProject: (project: P) => string; ofRow: (row: R) => string; within: (row: R) => string | null },
): (Slide<R, P> & { space: Space; projects: P[] })[] {
  const listed = projects.filter((project) => !project.out_of_sidebar);
  const hidden = new Set(projects.flatMap((project) => (project.out_of_sidebar ? [project.id] : [])));
  const shows = (space: Space, row: R) => listedIn("space", row, seen.within(row)) || (space.view !== "projects" && listedIn("inbox", row));
  return list.map((space) => ({
    id: space.id,
    space,
    projects: listed.filter((project) => seen.ofProject(project) === space.id),
    rows: rows.filter((row) => !(row.project && hidden.has(row.project)) && seen.ofRow(row) === space.id && shows(space, row)),
  }));
}

/** How many project and space colours there are: the tiles, theme.css's `tile-*`. */
export const TINT_COUNT = 10;
/** A project's or space's colour, its place in the tiles: the one picked in its settings, else its name's. */
export const tintOf = (each: { name: string; colour?: number | null }): number => each.colour ?? hueOf(each.name, TINT_COUNT);
/** The order a new space's colour is picked in. */
export const TINT_ORDER = [4, 2, 7, 5, 6, 8, 9, 1, 0, 3] as const;
/** The first colour no space or project uses, Sky when all are: a new space's. */
export function nextProjectTint(taken: readonly { name: string; colour?: number | null }[]): number {
  const used = new Set(taken.map(tintOf));
  return TINT_ORDER.find((index) => !used.has(index)) ?? 4;
}

/** Our own icons a space can wear (`glyph:<name>`), eight to a row. */
export const GLYPHS = [
  "House", "Star", "Bolt", "Lightbulb", "Sparkle", "Globe", "MapPin", "Pin",
  "Code", "Terminal", "Tools", "Bug", "Nodes", "Plug", "Storage", "Desktop",
  "Chat", "Bell", "Document", "Folder", "Tag", "BarChart", "Images", "Camera",
  "Mic", "Phone", "Key", "Lock", "Cursor", "Sun", "Moon", "Stack",
] as const;

/** A space's icon, `kind:value` (spaces.ts): `emoji`, `glyph` or `image`; none when it has no icon. */
export function iconOf(icon: string | null | undefined): { kind?: "emoji" | "glyph" | "image" | string; value?: string } {
  const at = icon?.indexOf(":") ?? -1;
  return icon && at > 0 ? { kind: icon.slice(0, at), value: icon.slice(at + 1) } : {};
}

/** Where a deleted space's projects and chats go: the space before it, the first one's to the next. */
export const deleteTarget = <S extends Pick<Space, "id">>(list: readonly S[], id: string): S | undefined => {
  const at = list.findIndex((each) => each.id === id);
  return list[at === 0 ? 1 : at - 1];
};

/** Delete space's ask: what it holds and where that goes. */
export function deleteSpaceWords(name: string, projects: number, chats: number, to: string) {
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  return {
    title: `Delete ${name}?`,
    description: projects + chats === 0 ? "It holds nothing." : `Its ${[projects && plural(projects, "project"), chats && plural(chats, "chat")].filter(Boolean).join(" and ")} ${projects + chats === 1 ? "moves" : "move"} to ${to}.`,
    confirm: "Delete space",
  };
}

/** What waits on you, its glyph: a usage limit a clock, a failure an exclamation, an approval a raised hand, else a question. */
export function markGlyph(mark: Mark, row: Pick<Row, "state"> & { reason?: unknown }): "limit" | "failed" | "approval" | "question" {
  if (row.state === "limited") return "limit";
  if (mark === "amber") return "failed";
  return row.state === "waiting_answer" && typeof row.reason === "object" && row.reason !== null && "approval" in row.reason ? "approval" : "question";
}

/** The open chat's thread as it stands, ahead of its row: a card waiting, its turn running or ended, or nothing known. */
export type LiveTurn = "" | "card" | "running" | "ended";

/** `session`'s turn as its thread shows it: a card waiting, its last turn running (or held open) or ended, nothing for an island or while its block waits, which Rust's row says. */
export function liveTurnOf(session: Pick<Session, "after" | "turns" | "approvals" | "questions"> | null | undefined): LiveTurn {
  if (!session || session.after != null) return "";
  if ((session.approvals ?? []).some((each) => !each.review && !each.revising) || (session.questions ?? []).some((each) => !each.held)) return "card";
  const turn = session.turns.at(-1);
  return turn && !turn.quiet && !turn.waits ? (turn.status === "running" || turn.held ? "running" : "ended") : "";
}
type Marked = Pick<Row, "mark" | "state" | "running" | "holding" | "workersBusy" | "background" | "watches" | "workerBg">;

/**
 * The mark a row draws [D173]: Rust's, and for the open chat what its thread already shows. `sending` a message on its
 * way, `answered` its question answered here, `inFront` its reply being read now.
 */
export function effectiveMark(row: Marked, { live, sending, answered, inFront }: { live: LiveTurn; sending: boolean; answered: boolean; inFront: boolean }): Mark {
  if (sending) return "working";
  if (live === "card") return "needs";
  if (row.mark === "needs" && !answered) return "needs";
  if (live === "running") return "working";
  if (row.mark === "working") {
    // Its own turn ended in the thread before Rust's row did; never while subagents, workers or a switch run.
    const endedOwn = live === "ended" && row.running === true && !row.holding && !row.workersBusy && !["limited", "out_of_credits", "unresumable"].includes(row.state);
    return endedOwn ? (hasBackground(row) ? "background" : null) : "working";
  }
  if (row.mark === "amber") return "amber";
  if (row.mark === "unread") return inFront ? (hasBackground(row) ? "background" : null) : "unread";
  if (answered) return hasBackground(row) ? "background" : null;
  return row.mark;
}

/** The open chat's row with the mark its icon shows (`effectiveMark`), where that's ahead of the row's own: only its section goes by it. */
export function standsAt<R extends Marked>(row: R, live: LiveTurn, sending = false): R {
  const stands = effectiveMark(row, { live, sending, answered: false, inFront: false });
  return stands === row.mark ? row : { ...row, stands };
}

/**
 * A row waiting on a card answered here (`answered`) works on at once, out of Needs you, until Rust's row catches up; a
 * refusal brings it back. One whose worker needs you still does. An answer ends its snooze, as Rust does.
 */
export const answeredRow = <R extends Pick<Row, "id" | "mark" | "state" | "workerNeeds"> & Partial<Pick<Row, "snoozed">>>(row: R, answered: (row: R) => boolean): R =>
  row.mark === "needs" && row.state === "waiting_answer" && !row.workerNeeds && answered(row) ? { ...row, mark: "working", snoozed: null } : row;

/** How often a row waiting on a usage limit redraws its words, while its reset is ahead. */
export const RESET_POLL_MS = 10_000;
