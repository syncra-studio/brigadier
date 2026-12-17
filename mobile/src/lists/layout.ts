// Pure layout builder matching desktop redesign (app/ui/src/sidebar/slide.tsx + groups.tsx) 1:1:
// - Inbox: pinned chats and live folders on top (no heading), + New chat, every space's Pull requests and Scheduled, Needs you, Working, Quiet, collapsible Snoozed, collapsible Archived.
// - Space: quiet + New chat row (with Add project), pinned chats/folders/projects on top (no PINNED heading), subtle hairline divider,
//   then the space's folders, then loose "Chats" group (when any are outside folders) and each Project directly as a top-level collapsible group (no PROJECTS heading, no "No chats" clutter, no Archived clutter).
import { isHelper, listedIn, needsYou } from "../../../app/shared/rows";
import { rankRuns } from "../../../app/shared/live-folders";
import { SCHEDULE_WORDS } from "../../../app/shared/scheduled";
import { archivedOf, deleting } from "../../../app/shared/session/actions";
import type { Space } from "../../../app/shared/spaces";
import { computers, type Listed, type ListedFolder, type ListedProject, type ListedSpace, shown } from "../mac/mac";
import { INBOX_SPACE } from "./ground";
import { autoAt, keptAt, type ListedPull, type LiveMark, type LiveReads, type PullsAt, stays, troubled } from "./LiveFolders";
import type { View as ListView } from "./view";

export type Hit = { id: string; snippet: string };

export type Line =
  | { kind: "newchat"; space: ListedSpace | null; showAddProject?: boolean }
  | { kind: "divider"; key: string }
  | { kind: "chats-head"; spaceKey: string; open: boolean; count: number; rows: Listed[] }
  | { kind: "project"; project: ListedProject; open: boolean; count: number; rows: Listed[] }
  | { kind: "folder"; folder: ListedFolder; open: boolean; count: number; indent: number; from?: ListedSpace; mark?: LiveMark; pulls?: PullsAt[]; rows?: Listed[] }
  | { kind: "auto"; live: "pulls" | "runs"; key: string; name: string; open: boolean; count: number; mark: LiveMark; pulls?: PullsAt[] }
  | { kind: "pull"; pull: ListedPull; indent: number; from?: ListedSpace }
  | { kind: "quiet"; key: string; words: string; indent: number }
  /** `key`: its own, where the same chat is also listed elsewhere in its section. */
  | { kind: "row"; key?: string; row: Listed; indent: number; badged: boolean; from?: ListedSpace; named?: boolean; dim?: boolean; snippet?: string }
  | { kind: "more"; groupKey: string; count: number };

export type Section = {
  key: string;
  title: string;
  data: Line[];
  open: boolean;
  noFold?: boolean;
  showView?: boolean;
};

export type SlideMeta = {
  key: string;
  space: ListedSpace | null;
  waiting: number;
};

export type LayoutParams = {
  pc: "all" | string;
  activeKey: string;
  v: ListView;
  everyProjects: ListedProject[];
  everyRows: Listed[];
  rows: Listed[];
  projects: ListedProject[];
  spaces: ListedSpace[];
  folders: ListedFolder[];
  connectedSet: ReadonlySet<string>;
  folded: readonly string[];
  expandedGroups: readonly string[];
  dockOpen: boolean;
  needle: string;
  hits: { q: string; hits: (Hit & { mac: string })[] };
  ready: boolean;
};

const GROUP_CAP = 5;
const FALLBACK_SPACE = (mac: string): ListedSpace => ({ id: "main", name: "Default", mac, colour: 4, intensity: 100 });

export function buildSlides({
  pc,
  activeKey,
  everyProjects,
  everyRows,
  rows,
  projects,
  spaces,
  connectedSet,
}: Pick<LayoutParams, "pc" | "activeKey" | "everyProjects" | "everyRows" | "rows" | "projects" | "spaces" | "connectedSet">) {
  const projectOf = new Map(everyProjects.map((p) => [`${p.mac}:${p.id}`, p]));
  const everyProject = [...projects].sort((a, b) => a.name.localeCompare(b.name));
  const byName = everyProject.filter((p) => connectedSet.has(p.mac));
  const onTwo = new Set(byName.filter((p, i) => byName.some((o, j) => i !== j && o.name === p.name && o.mac !== p.mac)).map((p) => p.name));

  const countByProject = new Map<string, number>();
  for (const r of rows) {
    if (!shown(r)) continue;
    const k = r.project ? `${r.mac}:${r.project}` : "__none__";
    countByProject.set(k, (countByProject.get(k) ?? 0) + 1);
  }

  const macsInView = pc === "all" ? [...new Set([...spaces.map((s) => s.mac), ...projects.map((p) => p.mac), ...rows.map((r) => r.mac)])] : [pc];
  const spaceList: ListedSpace[] = [];
  for (const mk of macsInView) {
    const mine = spaces.filter((s) => s.mac === mk);
    if (mine.length) spaceList.push(...mine);
    else if (projects.some((p) => p.mac === mk) || rows.some((r) => r.mac === mk)) spaceList.push(FALLBACK_SPACE(mk));
  }

  const spaceKeyOfProject = (p: ListedProject) => {
    if (p.space) {
      const k = `${p.mac}:${p.space}`;
      if (spaceList.some((s) => `${s.mac}:${s.id}` === k)) return k;
    }
    const first = spaceList.find((s) => s.mac === p.mac);
    return first ? `${first.mac}:${first.id}` : INBOX_SPACE;
  };
  const spaceKeyOfRow = (r: Listed) => {
    const proj = r.project ? projectOf.get(`${r.mac}:${r.project}`) : undefined;
    if (proj) return spaceKeyOfProject(proj);
    if (r.space) {
      const k = `${r.mac}:${r.space}`;
      if (spaceList.some((s) => `${s.mac}:${s.id}` === k)) return k;
    }
    const first = spaceList.find((s) => s.mac === r.mac);
    return first ? `${first.mac}:${first.id}` : INBOX_SPACE;
  };

  const slides: SlideMeta[] = [
    { key: INBOX_SPACE, space: null, waiting: rows.filter((r) => shown(r) && !r.snoozed && needsYou(r)).length },
    ...spaceList.map((s) => {
      const key = `${s.mac}:${s.id}`;
      return { key, space: s, waiting: rows.filter((r) => shown(r) && !r.snoozed && needsYou(r) && listedIn("space", r) && spaceKeyOfRow(r) === key).length };
    }),
  ];

  const validKey = activeKey === INBOX_SPACE || slides.some((s) => s.key === activeKey) ? activeKey : INBOX_SPACE;
  const activeIndex = Math.max(0, slides.findIndex((s) => s.key === validKey));
  const selectedSpace = slides[activeIndex]?.space ?? null;

  return {
    projectOf,
    everyProject,
    byName,
    onTwo,
    countByProject,
    spaceList,
    slides,
    activeIndex,
    currentKey: validKey,
    selectedSpace,
    spaceKeyOfProject,
    spaceKeyOfRow,
    everyRows,
  };
}

export function buildSlideSections(
  slideKey: string,
  meta: ReturnType<typeof buildSlides>,
  params: LayoutParams,
  live: LiveReads,
): { sections: Section[]; isEmptySpace: boolean } {
  const { pc, v, everyRows, rows, projects, folders, connectedSet, folded, expandedGroups, dockOpen, needle, hits, ready } = params;
  const isOpen = (key: string) => !folded.includes(key);
  const rank = (row: Listed) => (v.sort === "updated" ? row.updated : row.sent);
  const byTime = (a: Listed, b: Listed) => rank(b) - rank(a);
  const byPin = (a: Listed, b: Listed) => (b.pinned ?? 0) - (a.pinned ?? 0);
  const show = (row: Listed) => (row.project ? !v.hidden.includes(`${row.mac}:${row.project}`) : !v.hideChats);

  const visible = rows.filter((row) => shown(row) && show(row));
  const active = visible.filter((row) => !row.snoozed);
  const snoozed = visible.filter((row) => row.snoozed && listedIn("inbox", row)).sort((a, b) => a.snoozed! - b.snoozed!);
  const archived = archivedOf(rows.filter((row) => !deleting(row) && show(row)));
  const away = pc !== "all" ? everyRows.filter((row) => row.mac !== pc && connectedSet.has(row.mac) && shown(row) && needsYou(row)).sort(byTime) : [];

  if (needle) {
    const low = needle.toLowerCase();
    const match = (row: Listed) =>
      row.title.toLowerCase().includes(low) ||
      (row.project ? (meta.projectOf.get(`${row.mac}:${row.project}`)?.name.toLowerCase().includes(low) ?? false) : false);
    const titled = rows.filter((row) => !isHelper(row) && match(row)).sort(byTime);
    const seen = new Set(titled.map((row) => `${row.mac}:${row.id}`));
    const matched = hits.q === needle ? hits.hits : [];
    const byId = new Map(rows.map((row) => [`${row.mac}:${row.id}`, row]));
    const inMessages = matched
      .filter((hit) => !seen.has(`${hit.mac}:${hit.id}`))
      .flatMap((hit) => {
        const row = byId.get(`${hit.mac}:${hit.id}`);
        return row && !isHelper(row) ? [{ kind: "row" as const, row, indent: 0, badged: true, dim: Boolean(row.archived), snippet: hit.snippet }] : [];
      });
    const sections: Section[] = [];
    if (titled.length) sections.push({ key: "found", title: "Chats", open: true, noFold: true, data: titled.map((row) => ({ kind: "row", row, indent: 0, badged: true, dim: Boolean(row.archived) })) });
    if (inMessages.length) sections.push({ key: "said", title: "In messages", open: true, noFold: true, data: inMessages });
    return { sections, isEmptySpace: false };
  }

  const sections: Section[] = [];
  if (away.length) sections.push({ key: "needs", title: "Needs you", open: true, noFold: true, data: away.map((row) => ({ kind: "row", row, indent: 0, badged: true, named: true })) });

  const slideSpace = meta.slides.find((s) => s.key === slideKey)?.space ?? null;

  const inPin = <T extends { pinned?: number | null }>(a: T, b: T) => (b.pinned ?? 0) - (a.pinned ?? 0);
  const spaceAt = (key: string) => meta.slides.find((s) => s.key === key)?.space ?? undefined;
  const pullLines = (key: string, at: PullsAt[], indent: number, badged: boolean): Line[] => {
    const { pulls, stale, read } = live.pulls(at);
    const from = ({ chat, project, at: { mac } }: ListedPull) => {
      const its = project && meta.projectOf.get(`${mac}:${project}`);
      return spaceAt(chat ? meta.spaceKeyOfRow(chat) : its ? meta.spaceKeyOfProject(its) : "");
    };
    return [
      ...pulls.map((pull): Line => ({ kind: "pull", pull, indent, from: badged ? from(pull) : undefined })),
      ...(stale || (read && !pulls.length) ? [{ kind: "quiet" as const, key: `quiet:${key}`, words: stale ?? "No pull requests", indent }] : []),
    ];
  };
  /** The folders a slide has by itself, while they hold anything: its pull requests, and its schedules by their chats, which are all the phone may read of them. */
  const autoLines = (): Line[] => {
    const at = live.auto(autoAt(slideSpace, pc === "all" ? [...connectedSet] : [pc]));
    const { pulls } = live.pulls(at);
    const runs = rankRuns(visible.filter((row) => !slideSpace || meta.spaceKeyOfRow(row) === slideKey));
    const top = runs[0]?.stand;
    const head = (kind: "pulls" | "runs", name: string, count: number, mark: LiveMark, at?: PullsAt[]) => ({ kind: "auto" as const, live: kind, key: `live:${kind}:${slideKey}`, name, count, mark, pulls: at, open: isOpen(`live:${kind}:${slideKey}`) });
    const prs = head("pulls", "Pull requests", pulls.length, troubled(pulls), at);
    const scheduled = head("runs", SCHEDULE_WORDS.title, runs.length, top === "needs" ? "needs" : top === "running" ? "working" : null);
    return [
      ...(pulls.length || stays(at) ? [prs, ...(prs.open ? pullLines(prs.key, at, 1, !slideSpace) : [])] : []),
      ...(runs.length ? [scheduled, ...(scheduled.open ? runs.map(({ run }): Line => ({ kind: "row", key: `run:${run.mac}:${run.id}`, row: run, indent: 1, badged: !slideSpace, from: slideSpace ? undefined : spaceAt(meta.spaceKeyOfRow(run)) })) : [])] : []),
    ];
  };
  /** A kept live folder and what's in it: its pull requests, or its schedule's chats, `its`. */
  const liveLines = (folder: ListedFolder, its: Listed[], indent: number, from?: ListedSpace): Line[] => {
    const open = isOpen(`folder:${folder.mac}:${folder.id}`);
    const pulls = folder.live!.kind === "pulls" ? [keptAt(folder)] : undefined;
    const prs = pulls && live.pulls(pulls).pulls;
    // A schedule's runs roll up as any folder's chats do, as the desktop's.
    const mark = prs ? troubled(prs) : null;
    return [
      { kind: "folder", folder, open, count: prs?.length ?? its.length, indent, from, mark, pulls, rows: prs ? undefined : its },
      ...(!open ? [] : pulls ? pullLines(folder.id, pulls, indent + 1, false) : its.map((row): Line => ({ kind: "row", row, indent: indent + 1, badged: folder.project === null }))),
    ];
  };

  // --- INBOX SLIDE (matches desktop slide.tsx:125-160) ---
  if (!slideSpace) {
    const inbox = active.filter((row) => listedIn("inbox", row));
    // The spaces' pinned live folders sit among the pinned chats; an open one's chats aren't listed again below.
    const kept = folders
      .filter((f) => f.live && f.pinned && (!f.project || projects.some((p) => p.mac === f.mac && p.id === f.project && !v.hidden.includes(`${p.mac}:${p.id}`))))
      .map((folder) => ({ folder, its: active.filter((row) => row.mac === folder.mac && row.within === folder.id && !row.pinned).sort(byTime) }));
    const above = new Set(kept.filter(({ folder }) => isOpen(`folder:${folder.mac}:${folder.id}`)).flatMap(({ its }) => its));
    const pinned = [
      ...inbox.filter((row) => row.pinned).map((row) => ({ pinned: row.pinned, lines: [{ kind: "row", row, indent: 0, badged: true }] as Line[] })),
      ...kept.map(({ folder, its }) => ({ pinned: folder.pinned, lines: liveLines(folder, its, 0, spaceAt(`${folder.mac}:${folder.space}`)) })),
    ].sort(inPin).flatMap((each) => each.lines);
    const rest = inbox.filter((row) => !row.pinned && !above.has(row));
    const needs = rest.filter(needsYou).sort(byTime);
    const working = rest.filter((row) => !needsYou(row) && row.mark === "working").sort(byTime);
    const quiet = rest.filter((row) => !needsYou(row) && row.mark !== "working").sort(byTime);

    // Pinned sits cleanly on top with NO heading (desktop slide.tsx:131).
    if (pinned.length) sections.push({ key: "pinned", title: "", open: true, noFold: true, data: pinned });
    if (ready && connectedSet.size > 0) sections.push({ key: "inbox-top", title: "", open: true, noFold: true, data: [{ kind: "newchat", space: null }, ...autoLines()] });
    let firstSection = true;
    const pushInboxSection = (key: string, title: string, list: Listed[]) => {
      if (!list.length) return;
      sections.push({ key, title, open: true, noFold: true, showView: firstSection, data: list.map((row) => ({ kind: "row", row, indent: 0, badged: true })) });
      firstSection = false;
    };
    pushInboxSection("inbox-needs", "Needs you", needs);
    pushInboxSection("inbox-working", "Working", working);
    pushInboxSection("inbox-quiet", "Quiet", quiet);
    if (snoozed.length) sections.push({ key: "snoozed", title: `Snoozed  ${snoozed.length}`, open: isOpen("snoozed"), data: isOpen("snoozed") ? snoozed.map((row) => ({ kind: "row", row, indent: 0, badged: true })) : [] });
    if (archived.length) sections.push({ key: "archived", title: `Archived  ${archived.length}`, open: dockOpen, data: dockOpen ? archived.map((row) => ({ kind: "row", row, indent: 0, badged: true, dim: true })) : [] });
    return { sections, isEmptySpace: false };
  }

  // --- SPACE SLIDE (exact desktop slide.tsx:161-188 + groups.tsx — NO PINNED/PROJECTS headers, NO "No chats", NO Archived) ---
  const inSpaceRows = active.filter((r) => listedIn("space", r) && meta.spaceKeyOfRow(r) === slideKey);
  const inSpaceProjects = projects.filter((p) => !v.hidden.includes(`${p.mac}:${p.id}`) && meta.spaceKeyOfProject(p) === slideKey);
  // One tied to a project that isn't showing stays out with it.
  const inSpaceFolders = folders
    .filter((f) => f.mac === slideSpace.mac && f.space === slideSpace.id && (!f.project || inSpaceProjects.some((p) => p.id === f.project)))
    .sort((a, b) => b.place - a.place);

  const pinnedChats = inSpaceRows.filter((r) => r.pinned).sort(byPin);
  const pinnedFolders = inSpaceFolders.filter((f) => f.pinned).sort(inPin);
  const folderIds = new Set(inSpaceFolders.map((f) => f.id));
  // The chats in no folder: the groups' own.
  const unpinnedRows = inSpaceRows.filter((r) => !r.pinned && !(r.within && folderIds.has(r.within)));

  const foldersIn = (id: string | null) => inSpaceFolders.filter((f) => f.parent === id && !f.pinned);
  const rowsIn = (id: string) => inSpaceRows.filter((r) => r.within === id && !r.pinned).sort(byTime);
  // Every chat in a folder and the folders in it.
  const deepIn = (id: string): Listed[] => [...rowsIn(id), ...foldersIn(id).flatMap((f) => deepIn(f.id))];
  const buildFolderLines = (folder: ListedFolder, indent: number): Line[] => {
    if (folder.live) return liveLines(folder, rowsIn(folder.id), indent);
    const open = isOpen(`folder:${folder.mac}:${folder.id}`);
    const rows = deepIn(folder.id);
    const out: Line[] = [{ kind: "folder", folder, open, count: rows.length, indent, rows }];
    if (!open) return out;
    for (const inner of foldersIn(folder.id)) out.push(...buildFolderLines(inner, indent + 1));
    for (const row of rowsIn(folder.id)) out.push({ kind: "row", row, indent: indent + 1, badged: folder.project === null });
    return out;
  };

  const buildProjectLines = (project: ListedProject): Line[] => {
    const pKey = `project:${project.mac}:${project.id}`;
    const pOpen = isOpen(pKey);
    const pRows = unpinnedRows.filter((r) => r.project === project.id && r.mac === project.mac).sort(byTime);
    const out: Line[] = [{ kind: "project", project, open: pOpen, count: pRows.length, rows: pRows }];
    if (!pOpen) return out;
    const shownRows = expandedGroups.includes(pKey) ? pRows : pRows.slice(0, GROUP_CAP);
    shownRows.forEach((row) => out.push({ kind: "row", row, indent: 1, badged: false }));
    if (pRows.length > shownRows.length) out.push({ kind: "more", groupKey: pKey, count: pRows.length - shownRows.length });
    return out;
  };

  const pinnedProjects = inSpaceProjects.filter((p) => p.pinned).sort((a, b) => (b.pinned ?? 0) - (a.pinned ?? 0));
  const regularProjects = inSpaceProjects.filter((p) => !p.pinned);
  const loose = unpinnedRows.filter((r) => !r.project).sort(byTime);

  const isEmptySpace = ready && inSpaceRows.length === 0 && inSpaceProjects.length === 0 && inSpaceFolders.length === 0;
  if (isEmptySpace) return { sections, isEmptySpace: true };

  // Top quiet "+ New chat" row with Add project action (desktop groups.tsx NewChatRow)
  const topLines: Line[] = [];
  if (ready && connectedSet.has(slideSpace.mac)) {
    topLines.push({ kind: "newchat", space: slideSpace, showAddProject: true });
  }

  // Pinned items directly below New chat — NO "PINNED" label (desktop slide.tsx:169-180)
  const pinnedLines: Line[] = [];
  for (const row of pinnedChats) pinnedLines.push({ kind: "row", row, indent: 0, badged: true });
  for (const folder of pinnedFolders) pinnedLines.push(...buildFolderLines(folder, 0));
  for (const project of pinnedProjects) pinnedLines.push(...buildProjectLines(project));

  // Unpinned: the folders, loose "Chats" group (only if any) + each Project directly (NO "PROJECTS" header!)
  const groupLines: Line[] = [...autoLines(), ...foldersIn(null).flatMap((folder) => buildFolderLines(folder, 0))];
  if (loose.length) {
    const cKey = `chats:${slideKey}`;
    const cOpen = isOpen(cKey);
    groupLines.push({ kind: "chats-head", spaceKey: slideKey, open: cOpen, count: loose.length, rows: loose });
    if (cOpen) {
      const shownLoose = expandedGroups.includes(cKey) ? loose : loose.slice(0, GROUP_CAP);
      shownLoose.forEach((row) => groupLines.push({ kind: "row", row, indent: 1, badged: false }));
      if (loose.length > shownLoose.length) groupLines.push({ kind: "more", groupKey: cKey, count: loose.length - shownLoose.length });
    }
  }

  if (v.grouping === "sessions") {
    const projectRows = unpinnedRows.filter((r) => r.project).sort(byTime);
    projectRows.forEach((row) => groupLines.push({ kind: "row", row, indent: 0, badged: true }));
  } else {
    const orderedProjects = [...regularProjects].sort((a, b) => {
      const aTop = unpinnedRows.filter((r) => r.project === a.id && r.mac === a.mac).reduce((m, r) => Math.max(m, rank(r)), 0);
      const bTop = unpinnedRows.filter((r) => r.project === b.id && r.mac === b.mac).reduce((m, r) => Math.max(m, rank(r)), 0);
      return bTop - aTop || a.name.localeCompare(b.name);
    });
    for (const project of orderedProjects) groupLines.push(...buildProjectLines(project));
  }

  const allSpaceLines: Line[] = [
    ...topLines,
    ...pinnedLines,
    ...(pinnedLines.length > 0 && groupLines.length > 0 ? [{ kind: "divider" as const, key: `div:${slideKey}` }] : []),
    ...groupLines,
  ];
  if (allSpaceLines.length) sections.push({ key: `space:${slideKey}`, title: "", open: true, noFold: true, data: allSpaceLines });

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
