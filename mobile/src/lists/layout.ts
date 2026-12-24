// The sessions list's slides, the desktop's sidebar (app/ui/src/sidebar/slide.tsx) laid out by the same rules
// (app/shared/sidebar.ts): All spaces first while it's on, then one slide a space, each computer's spaces in turn. A slide is New chat, its pinned over a hairline,
// its Pull requests and Scheduled, its folders, then its chats as its view has them (the Inbox view by what needs you,
// works and is quiet, or the Projects view with Chats and each project a group), Snoozed and Archived at its foot.
import { unmarked } from "../../../app/shared/find";
import { attentionOf, isHelper, needsYou } from "../../../app/shared/rows";
import { rankRuns } from "../../../app/shared/live-folders";
import { SCHEDULE_WORDS } from "../../../app/shared/scheduled";
import { archivedOf, deleting } from "../../../app/shared/session/actions";
import { allSlide, type FolderEntry, type Laid, lay, placing, SECTIONS, type Slide, spaceSlides } from "../../../app/shared/sidebar";
import { ALL_SPACES, type Space } from "../../../app/shared/spaces";
import { computers, type Listed, type ListedFolder, type ListedProject, type ListedSpace, shown } from "../mac/mac";
import type { ArchiveFilter } from "./actions";
import { INBOX_SPACE } from "./ground";
import { autoAt, keptAt, type ListedPull, type LiveMark, type LiveReads, type PullsAt, troubled } from "./LiveFolders";

export type Hit = { id: string; snippet: string };
export type Group = Laid<Listed, ListedProject>;

export type Line =
  | { kind: "newchat"; space: ListedSpace }
  | { kind: "divider"; key: string }
  | { kind: "group"; laid: Group; slideKey: string; space: ListedSpace }
  | { kind: "folder"; folder: ListedFolder; open: boolean; count: number | string | null; indent: number; mark?: LiveMark; pulls?: PullsAt[]; rows?: Listed[] }
  | { kind: "auto"; live: "pulls" | "runs"; key: string; name: string; open: boolean; count: number | string | null; mark: LiveMark; pulls?: PullsAt[]; space: ListedSpace }
  | { kind: "pull"; pull: ListedPull; indent: number }
  | { kind: "quiet"; key: string; words: string; indent: number; press?: () => void }
  /** `key`: its own, where the same chat is also listed elsewhere on the slide. */
  | { kind: "row"; key?: string; row: Listed; indent: number; badged: boolean; named?: boolean; dim?: boolean; snippet?: string }
  | { kind: "more"; groupKey: string; count: number };

/** Archived's section open: its filter as it applies there, the projects to pick from, and the chats shown that can be picked. */
export type ArchiveShown = { filter: ArchiveFilter; projects: { value: string; label: string }[]; rows: Listed[] };
export type Section = { key: string; title: string; data: Line[]; open: boolean; noFold?: boolean; archive?: ArchiveShown };

/** The Archived section of `rows`, as the filter has them; a project with none archived here filters nothing. */
function archiveSection(rows: Listed[], open: boolean, set: ArchiveFilter, projectOf: ReadonlyMap<string, ListedProject>, connected: ReadonlySet<string>): Section {
  const title = `Archived  ${rows.length}`;
  if (!open) return { key: "archived", title, open, data: [] };
  const projects = [...new Map(rows.flatMap((r) => (r.project ? [[r.project, r.mac] as const] : [])))]
    .map(([id, mac]) => ({ value: id, label: projectOf.get(`${mac}:${id}`)?.name ?? id }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const filter = projects.some((each) => each.value === set.project) ? set : { ...set, project: "all" };
  const found = rows
    .filter((r) => (filter.kind === "all" || (filter.kind === "session") === Boolean(r.project)) && (filter.project === "all" || r.project === filter.project))
    .sort((a, b) => (filter.order === "alphabetical" ? a.title.localeCompare(b.title) : (b.updated ?? 0) - (a.updated ?? 0)));
  return {
    key: "archived", title, open,
    data: found.length ? found.map((each) => ({ kind: "row", row: each, indent: 0, badged: true, dim: true })) : [{ kind: "quiet", key: "quiet:archived", words: "No archived chats match", indent: 0 }],
    archive: { filter, projects, rows: found.filter((r) => connected.has(r.mac)) },
  };
}

/** A space's slide: its key (`mac:space`), the chats and projects it shows, and whether any of its chats wants you. */
export type SlideMeta = { key: string; space: ListedSpace; slide: Slide<Listed, ListedProject>; attention: boolean };

export type LayoutParams = {
  pc: "all" | string;
  activeKey: string;
  everyRows: Listed[];
  rows: Listed[];
  projects: ListedProject[];
  everyProjects: ListedProject[];
  spaces: ListedSpace[];
  /** All spaces, of every computer shown; null once removed. */
  all: ListedSpace | null;
  folders: ListedFolder[];
  connectedSet: ReadonlySet<string>;
  /** The live folders open, `mac:id`, and those that show by themselves, `live:kind:slide`: each starts folded. */
  openLive: readonly string[];
  /** The groups whose "N more" was pressed, `slide|group`. */
  expandedGroups: readonly string[];
  dockOpen: boolean;
  archive: ArchiveFilter;
  needle: string;
  hits: { q: string; hits: (Hit & { mac: string })[] };
  ready: boolean;
};

const FALLBACK_SPACE = (mac: string): ListedSpace => ({ id: "main", name: "Default", mac, colour: 4, intensity: 100 });
/** A chat as the slides list it: live, not being deleted. */
const listed = (row: Listed) => shown(row) && !deleting(row);
const within = (row: Listed) => row.within ?? null;

export function buildSlides({ pc, activeKey, rows, projects, everyProjects, spaces, all }: Pick<LayoutParams, "pc" | "activeKey" | "rows" | "projects" | "everyProjects" | "spaces" | "all">) {
  const projectOf = new Map(everyProjects.map((p) => [`${p.mac}:${p.id}`, p]));
  const byName = [...projects].sort((a, b) => a.name.localeCompare(b.name));
  const onTwo = new Set(byName.filter((p, i) => byName.some((o, j) => i !== j && o.name === p.name && o.mac !== p.mac)).map((p) => p.name));

  const macs = pc === "all" ? [...new Set([...spaces.map((s) => s.mac), ...projects.map((p) => p.mac), ...rows.map((r) => r.mac)])] : [pc];
  const placed = new Map<string, ReturnType<typeof placing>>();
  const slides: SlideMeta[] = [];
  const [allRows, allProjects]: [Listed[], ListedProject[]] = [[], []];
  for (const mac of macs) {
    const own = spaces.filter((s) => s.mac === mac);
    const list = own.length ? own : [FALLBACK_SPACE(mac)];
    // In Rust's order, as dragged; one being removed is gone at once, with its chats.
    const mine = projects.filter((p) => p.mac === mac && !p.removing).sort((a, b) => (a.place ?? 0) - (b.place ?? 0));
    const leaving = new Set(projects.flatMap((p) => (p.mac === mac && p.removing ? [p.id] : [])));
    const at = placing(list, mine);
    placed.set(mac, at);
    const its = rows.filter((r) => r.mac === mac && listed(r) && !(r.project && leaving.has(r.project)));
    allRows.push(...its);
    allProjects.push(...mine);
    spaceSlides(list, its, mine, { ...at, within }).forEach((slide, i) => {
      const space = list[i]!;
      slides.push({ key: `${mac}:${space.id}`, space, slide, attention: attentionOf(slide.rows, null) });
    });
  }

  const spaceList = slides.map((s) => s.space);
  if (all && slides.length) {
    const slide = allSlide(all, allRows, allProjects, within);
    slides.unshift({ key: INBOX_SPACE, space: all, slide, attention: attentionOf(slide.rows, null) });
  }

  const currentKey = slides.some((s) => s.key === activeKey) ? activeKey : (slides[0]?.key ?? "");
  const activeIndex = Math.max(0, slides.findIndex((s) => s.key === currentKey));
  const spaceKeyOfProject = (p: ListedProject) => ((at) => (at ? `${p.mac}:${at.ofProject(p)}` : ""))(placed.get(p.mac));
  const spaceKeyOfRow = (r: Listed) => ((at) => (at ? `${r.mac}:${at.ofRow(r)}` : ""))(placed.get(r.mac));
  return {
    projectOf,
    byName,
    onTwo,
    spaceList,
    slides,
    activeIndex,
    currentKey,
    selectedSpace: slides[activeIndex]?.space ?? null,
    spaceKeyOfProject,
    spaceKeyOfRow,
  };
}

export function buildSlideSections(slideKey: string, meta: ReturnType<typeof buildSlides>, params: LayoutParams, live: LiveReads): { sections: Section[]; isEmptySpace: boolean } {
  const { pc, everyRows, rows, folders, connectedSet, openLive, expandedGroups, dockOpen, needle, hits, ready } = params;
  const byTime = (a: Listed, b: Listed) => b.sent - a.sent;

  if (needle) {
    const low = needle.toLowerCase();
    // Never a worker's, a note's, one being deleted or a helper: the list shows none of those.
    const found = (row: Listed) => !row.worker && !row.noteChat && !deleting(row) && !isHelper(row);
    const match = (row: Listed) =>
      row.title.toLowerCase().includes(low) || (row.project ? (meta.projectOf.get(`${row.mac}:${row.project}`)?.name.toLowerCase().includes(low) ?? false) : false);
    const titled = rows.filter((row) => found(row) && match(row)).sort(byTime);
    const seen = new Set(titled.map((row) => `${row.mac}:${row.id}`));
    const byId = new Map(rows.map((row) => [`${row.mac}:${row.id}`, row]));
    const inMessages = (hits.q === needle ? hits.hits : [])
      .filter((hit) => !seen.has(`${hit.mac}:${hit.id}`))
      .flatMap((hit) => {
        const row = byId.get(`${hit.mac}:${hit.id}`);
        return row && found(row) ? [{ kind: "row" as const, row, indent: 0, badged: true, dim: Boolean(row.archived), snippet: unmarked(hit.snippet) || hit.snippet }] : [];
      });
    const sections: Section[] = [];
    if (titled.length) sections.push({ key: "found", title: "Chats", open: true, noFold: true, data: titled.map((row) => ({ kind: "row", row, indent: 0, badged: true, dim: Boolean(row.archived) })) });
    if (inMessages.length) sections.push({ key: "said", title: "In messages", open: true, noFold: true, data: inMessages });
    return { sections, isEmptySpace: false };
  }

  const sections: Section[] = [];
  const away = pc !== "all" ? everyRows.filter((row) => row.mac !== pc && connectedSet.has(row.mac) && listed(row) && !row.scheduling && needsYou(row)).sort(byTime) : [];
  if (away.length) sections.push({ key: "needs", title: SECTIONS.needs, open: true, noFold: true, data: away.map((row) => ({ kind: "row", row, indent: 0, badged: true, named: true })) });

  const here = meta.slides.find((s) => s.key === slideKey);
  if (!here) return { sections, isEmptySpace: false };
  const { space, slide } = here;
  const mac = space.mac;
  const isAll = space.id === ALL_SPACES;
  const inHere = (r: Listed) => isAll || (r.mac === mac && meta.spaceKeyOfRow(r) === slideKey);
  const opened = (key: string) => openLive.includes(key);
  // A live folder's open is this phone's alone, and starts folded; any other's is Rust's, the same everywhere.
  const own = folders.filter((f) => isAll || f.mac === mac).map((f) => (f.live ? { ...f, open: opened(`${f.mac}:${f.id}`) } : f));
  const more = expandedGroups.flatMap((key) => (key.startsWith(`${slideKey}|`) ? [key.slice(slideKey.length + 1)] : []));
  const laid = lay(slide, null, more, { folders: own, within, folded: (project) => Boolean(project.folded), hides: true });
  // All spaces' folders go space by space.
  const itsFolders = isAll ? meta.spaceList.flatMap((each) => laid.folders.filter(({ folder }) => (folder as ListedFolder).mac === each.mac && folder.space === each.id)) : laid.folders;

  const row = (each: Listed, indent: number, badged: boolean, key?: string): Line => ({ kind: "row", key, row: each, indent, badged });
  const pullLines = (key: string, at: PullsAt[], indent: number): Line[] => {
    const { pulls, lines } = live.pulls(at);
    return [
      ...pulls.map((pull): Line => ({ kind: "pull", pull, indent })),
      ...lines.map((line): Line => ({ ...line, kind: "quiet", key: `quiet:${key}:${line.key}`, indent })),
    ];
  };
  const groupLines = (each: Group): Line[] => [
    { kind: "group", laid: each, slideKey, space },
    ...each.shown.map((one) => row(one, 1, false)),
    ...(each.more > 0 ? [{ kind: "more" as const, groupKey: `${slideKey}|${each.key}`, count: each.more }] : []),
  ];
  const folderLines = ({ folder, entries, rows: inside }: FolderEntry<Listed>, indent: number): Line[] => {
    const its = folder as ListedFolder;
    const pulls = its.live?.kind === "pulls" ? [keptAt(its)] : undefined;
    const read = pulls && live.pulls(pulls);
    const head: Line = { kind: "folder", folder: its, open: its.open, count: read ? read.count : inside.length, indent, mark: read ? troubled(read.pulls) : null, pulls, rows: read ? undefined : inside };
    if (!its.open) return [head];
    if (pulls) return [head, ...pullLines(its.id, pulls, indent + 1)];
    return [head, ...entries.flatMap((entry) => (entry.folder ? folderLines(entry, indent + 1) : [row(entry.row, indent + 1, its.project === null)]))];
  };
  /** The folders a slide has by itself, while they hold anything and aren't hidden: its pull requests, and its schedules by their chats. */
  const autoLines = (): Line[] => {
    const hidden = space.hidden_live ?? [];
    const at = hidden.includes("pulls") ? [] : live.auto(autoAt(space));
    const { pulls, count, stays } = live.pulls(at);
    const runs = hidden.includes("runs") ? [] : rankRuns(rows.filter((r) => listed(r) && inHere(r)));
    const top = runs[0]?.stand;
    const head = (kind: "pulls" | "runs", name: string, count: number | string | null, mark: LiveMark, pullsAt?: PullsAt[]) => {
      const key = `live:${kind}:${slideKey}`;
      return { kind: "auto" as const, live: kind, key, name, count, mark, pulls: pullsAt, open: opened(key), space };
    };
    const prs = head("pulls", "Pull requests", count, troubled(pulls), at);
    const scheduled = head("runs", SCHEDULE_WORDS.title, runs.length, top === "needs" ? "needs" : top === "running" ? "working" : null);
    return [
      ...(pulls.length || stays ? [prs, ...(prs.open ? pullLines(prs.key, at, 1) : [])] : []),
      ...(runs.length ? [scheduled, ...(scheduled.open ? runs.map(({ run }) => row(run, 1, false, `run:${run.mac}:${run.id}`)) : [])] : []),
    ];
  };

  const auto = autoLines();
  const archived = archivedOf(rows.filter((r) => !deleting(r) && !r.worker && !r.noteChat && inHere(r)));
  if (ready && slide.rows.length === 0 && !slide.projects?.length && !own.some((f) => isAll || f.space === space.id) && !auto.length && !archived.length) return { sections, isEmptySpace: true };

  const pinned = laid.pinned.flatMap((item): Line[] => ("row" in item ? [row(item.row, 0, true)] : "group" in item ? groupLines(item.group) : folderLines(item.folder, 0)));
  const top: Line[] = [
    ...(ready && (isAll && pc === "all" ? connectedSet.size : connectedSet.has(mac)) ? [{ kind: "newchat" as const, space }] : []),
    ...pinned,
    ...(pinned.length ? [{ kind: "divider" as const, key: `div:${slideKey}` }] : []),
    ...auto,
    ...itsFolders.flatMap((entry) => folderLines(entry, 0)),
  ];
  if (top.length) sections.push({ key: `top:${slideKey}`, title: "", open: true, noFold: true, data: top });
  for (const [title, its] of laid.sections) {
    if (its.length) sections.push({ key: `${slideKey}:${title}`, title, open: true, noFold: true, data: its.map((each) => row(each, 0, true)) });
  }
  const groups = laid.groups.flatMap(groupLines);
  if (groups.length) sections.push({ key: `groups:${slideKey}`, title: "", open: true, noFold: true, data: groups });
  if (laid.snoozed.length) sections.push({ key: `snoozed:${slideKey}`, title: SECTIONS.snoozed, open: true, noFold: true, data: laid.snoozed.map((each) => row(each, 0, true)) });
  if (archived.length) sections.push(archiveSection(archived, dockOpen, params.archive, meta.projectOf, connectedSet));
  return { sections, isEmptySpace: false };
}

/** Find the Space that owns a session (by its project's space or its own loose space), for Thread/Start tinting. */
export function findSpaceFor(pk: string, projectId?: string | null, rowSpace?: string | null): Space | null {
  const comp = computers.get()[pk];
  if (!comp) return null;
  const spaces = comp.spaces ?? [];
  if (!spaces.length) return null;
  const proj = projectId ? comp.projects.find((p) => p.id === projectId) : undefined;
  const sid = proj?.space ?? rowSpace;
  return (sid ? spaces.find((s) => s.id === sid) : undefined) ?? spaces[0] ?? null;
}

/** What each line of the list is known by. */
export const lineKey = (line: Line) =>
  line.kind === "group" ? `g:${line.slideKey}:${line.laid.key}`
  : line.kind === "folder" ? `f:${line.folder.mac}:${line.folder.id}`
  : line.kind === "row" ? line.key ?? `${line.row.mac}:${line.row.id}`
  : line.kind === "pull" ? `pr:${line.pull.at.mac}:${line.pull.at.id}:${line.pull.ref}`
  : line.kind === "more" ? `m:${line.groupKey}`
  : line.kind === "divider" || line.kind === "auto" || line.kind === "quiet" ? line.key
  : `nc:${line.space.mac}:${line.space.id}`;

/** Most recently messaged project in `projects`, matching desktop Home default. */
export function lastProject(rows: readonly Listed[], projects: readonly ListedProject[]): ListedProject | undefined {
  const byKey = new Map(projects.map((p) => [`${p.mac}:${p.id}`, p]));
  let best: ListedProject | undefined;
  let at = -1;
  for (const row of rows) {
    if (!row.project || !shown(row)) continue;
    const project = byKey.get(`${row.mac}:${row.project}`);
    if (project && row.sent > at) (at = row.sent, best = project);
  }
  return best;
}
