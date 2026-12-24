// The sessions list's live folders, as the desktop's (app/ui/src/sidebar/live-pulls.tsx): each computer's reads of their
// pull requests, and the rows they're drawn with. A schedule's runs need no read: they're chats the list has.
import { memo, useEffect, useMemo, useReducer, useRef, useSyncExternalStore } from "react";
import { AppState, Linking, Pressable, Text, View } from "react-native";
import { byUrgency, inTrouble, LOOK_MS, type LivePull, normPullRef, PULL_FILTERS, PULL_PREFS, pullBadge, pullReadKey, pullReads, type PullTone, type SeenPull, staleWords } from "../../../app/shared/live-folders";
import { folderPulls, isPullsFiltered, pullChats, pullCommands, pullCountText, pullsAbout, pullsLines, pullsStand, type RepoScope, seenPull } from "../../../app/shared/live-pulls";
import type { PullRequest } from "../../../app/shared/pull-requests";
import type { Live, PullFolderPrefs, SpaceCommand } from "../../../app/shared/spaces";
import { SCHEDULE_WORDS } from "../../../app/shared/scheduled";
import { store } from "../../../app/shared/store";
import { HandRaised, PR_LOOK, SidebarSpinner, Warning } from "../../../app/ui/src/icons";
import { Clock, PullRequestOpen } from "../../../app/ui/src/icons/source";
import { Spin } from "../compose/motion";
import { forMac } from "../compose/state";
import { haptic } from "../haptics";
import { focus } from "../link";
import { computers, type Listed, type ListedFolder, type ListedProject, type ListedSpace } from "../mac/mac";
import { goPrChat, openPr } from "../prs/open";
import { color, colorOf, space as sp } from "../theme";
import type { Choice } from "./actions";
import { Held, Rolled, st } from "./rows";
import { change } from "./spaces";

/** Where a folder's filter and dismissed are kept: its computer, and its own id or its space's ("all": the Inbox's). */
export type PullsAt = { mac: string; id: string; space: string | null };
export type ListedPull = LivePull & { at: PullsAt; chat?: Listed };
/** A quiet line under a folder's pull requests; `press`, where it loads more or reads again. */
export type PullsQuiet = { key: string; words: string; press?: () => void };
/** `count` as it's said (`30+` with more to load); `stays`: one that shows by itself is kept though it's empty. */
export type PullsRead = { pulls: ListedPull[]; count: string | null; lines: PullsQuiet[]; stays: boolean; again: () => void };
/** What the layout asks of the pull requests: a folder's, and whether it shows by itself. */
export type LiveReads = { pulls: (at: PullsAt[]) => PullsRead; auto: (at: PullsAt[]) => PullsAt[] };

const ALL = "all";
const readers = new Map<string, ReturnType<typeof pullReads>>();
const readerOf = (mac: string) => readers.get(mac) ?? readers.set(mac, pullReads(forMac(mac).run)).get(mac)!;
/** Each computer's repositories by project and accounts signed in, and whether its folders show by themselves (its own setting). */
type About = { projects: RepoScope[]; accountKeys?: string[]; auto: boolean };
const about = store<Record<string, About>>({});
const asked = new Map<string, { ids: string; at: number }>();
/** The folders changed this run: one that shows by itself stays while it's empty, so its filter can be put back. */
const touched = store<ReadonlySet<string>>(new Set());
const keyOf = (at: PullsAt) => `${at.mac}:${at.id}`;

async function learn(mac: string, ids: string) {
  const was = asked.get(mac);
  if (was?.ids === ids && Date.now() - was.at < LOOK_MS) return;
  asked.set(mac, { ids, at: Date.now() });
  const { run } = forMac(mac);
  const [scopes, settings] = await Promise.all([run(["host", "@", "scopes"]), run(["settings"])]);
  if (!settings.ok) return void asked.delete(mac);
  // With no repositories read, the folder has its chats' pull requests alone.
  const { projects, accountKeys } = (scopes.ok ? scopes : (about.get()[mac] ?? { projects: [] })) as About;
  about.set({ ...about.get(), [mac]: { projects, accountKeys, auto: Boolean(settings.live_pr_folders) } });
}

/** Each computer's pull request pages' last reads, which its folders' rows take where they're newer. */
const pages = store<Record<string, ReadonlyMap<string, SeenPull>>>({});
export function sawPr(mac: string, pr: PullRequest) {
  const [key, seen] = seenPull(pr) ?? [];
  const was = pages.get()[mac];
  if (key && seen && seen.at > (was?.get(key)?.at ?? 0)) pages.set({ ...pages.get(), [mac]: new Map(was).set(key, seen) });
}

type Lists = {
  /** Connected computers. */
  macs: ReadonlySet<string>;
  rows: Listed[];
  projects: ListedProject[];
  folders: ListedFolder[];
  pullPrefs: Record<string, Record<string, PullFolderPrefs> | undefined>;
  spaceKeyOfRow: (row: Listed) => string;
  spaceKeyOfProject: (project: ListedProject) => string;
};

/** Reads the pull requests of the folders on the slide showing, `slide`, while the list is in `front`. */
export function useLiveReads(slide: string, slideSpace: ListedSpace | null, front: boolean, held: Lists): LiveReads {
  const { macs, rows, projects, folders, pullPrefs, spaceKeyOfRow, spaceKeyOfProject } = held;
  const [rev, redraw] = useReducer((n: number) => n + 1, 0);
  const on = [...macs].join();
  useEffect(() => {
    const offs = [about.subscribe(redraw), touched.subscribe(redraw), pages.subscribe(redraw), ...[...macs].map((mac) => readerOf(mac).all.subscribe(redraw))];
    return () => offs.forEach((off) => off());
  }, [on]);

  const ids = JSON.stringify([...macs].map((mac) => [mac, projects.filter((each) => each.mac === mac).map((each) => each.id).sort().join()]));
  useEffect(() => {
    if (front) for (const [mac, its] of JSON.parse(ids) as [string, string][]) void learn(mac, its);
  }, [front, ids]);

  const { reads, queryOf } = useMemo(() => {
    const prefsOf = (at: PullsAt) => pullPrefs[at.mac]?.[at.id] ?? PULL_PREFS;
    const inside = (at: PullsAt, key: string) => at.space === null || key === `${at.mac}:${at.space}`;
    const places = new Map(projects.map((each) => [`${each.mac}:${each.id}`, spaceKeyOfProject(each)]));
    const aboutOf = (at: PullsAt) => pullsAbout(prefsOf(at), about.get()[at.mac], (id) => inside(at, places.get(`${at.mac}:${id}`) ?? ""));
    const queryOf = (at: PullsAt) => aboutOf(at).query;
    const done = new Map<string, PullsRead>();
    const reads: LiveReads = {
      pulls(ats) {
        const all = ats.map(keyOf).join();
        const was = done.get(all);
        if (was) return was;
        const by = new Map<string, ListedPull>();
        const reads = ats.map((at) => {
          const prefs = prefsOf(at), its = about.get()[at.mac], { picked, scoped, repos, query } = aboutOf(at), reader = readerOf(at.mac), online = macs.has(at.mac);
          const stand = query ? pullsStand(reader, pullReadKey(query)) : null;
          // Till its one project's repositories are read, which chats are its is not known.
          const chats = its || !prefs.project || prefs.project === ALL ? pullChats(rows.filter((row) => row.mac === at.mac), prefs, picked, (row) => inside(at, spaceKeyOfRow(row))) : [];
          for (const pull of folderPulls(chats, prefs, repos, its?.accountKeys, stand, pages.get()[at.mac])) {
            const key = normPullRef(pull.ref, pull.url);
            // One on two computers is shown once, from the first with a chat of it.
            if (!by.has(key) || (pull.session && !by.get(key)!.session)) by.set(key, { ...pull, at, chat: pull.session ? chats.find((row) => row.id === pull.session) : undefined });
          }
          const stale = staleWords(stand?.found?.authIssue, stand?.found?.error);
          return { at, prefs, scoped, online, stale, read: Boolean(its && (!stand || stand.loaded)), complete: Boolean(scoped && its && online && !stale && (!stand || stand.complete)), hasMore: Boolean(stand?.hasMore), loadingMore: Boolean(stand?.loadingMore), lowerBound: Boolean(stand?.lowerBound), more: () => void (query && reader.more(query)), again: () => void (query && reader.again(query)) };
        });
        const pulls = [...by.values()].sort(byUrgency);
        const lines = reads.flatMap((each) => pullsLines(each.prefs, pulls.length, each).map(({ key, words, does }): PullsQuiet => ({ key: `${key}:${keyOf(each.at)}`, words, press: does && each[does] })));
        const read: PullsRead = { pulls, count: pullCountText(pulls.length, reads.some((each) => each.lowerBound)), lines, stays: reads.some((each) => each.hasMore || touched.get().has(keyOf(each.at)) || isPullsFiltered(each.prefs)), again: () => reads.forEach((each) => each.again()) };
        done.set(all, read);
        return read;
      },
      auto: (ats) => ats.filter((at) => about.get()[at.mac]?.auto && !folders.some((each) => each.mac === at.mac && each.live?.kind === "pulls" && each.space === at.space)),
    };
    return { reads, queryOf };
  }, [rev, rows, projects, folders, pullPrefs, spaceKeyOfRow, spaceKeyOfProject]);

  const kept = folders.filter((each) => each.live?.kind === "pulls" && `${each.mac}:${each.space}` === slide).map(keptAt);
  const auto = slideSpace?.hidden_live?.includes("pulls") ? [] : reads.auto(autoAt(slideSpace, [...macs]));
  // One you changed that has some again is as any other: it goes once they're done.
  const some = auto.filter((at) => touched.get().has(keyOf(at)) && reads.pulls([at]).pulls.length).map(keyOf).join();
  useEffect(() => {
    if (some) touched.set(new Set([...touched.get()].filter((each) => !some.split(",").includes(each))));
  }, [some]);
  const showing = [...auto, ...kept].filter((at) => macs.has(at.mac));
  const looks = JSON.stringify(showing.flatMap((at) => ((query) => (query ? [[at.mac, query]] : []))(queryOf(at))));
  const stamp = useSyncExternalStore(computers.subscribe, () => [...macs].map((mac) => computers.get()[mac]?.pulls ?? 0).join());
  const stamped = useRef(stamp);
  useEffect(() => {
    if (!front) return;
    const look = (now = false) => AppState.currentState === "active" && (JSON.parse(looks) as [string, string][]).forEach(([mac, query]) => readerOf(mac).look(query, null, now));
    look(stamped.current !== stamp);
    stamped.current = stamp;
    const timer = setInterval(() => look(), LOOK_MS);
    const active = AppState.addEventListener("change", () => look());
    return () => (clearInterval(timer), active.remove());
  }, [front, looks, stamp]);
  return reads;
}

/** Where a slide's own Pull requests folder is kept: its space's, or the Inbox's on every computer. */
export const autoAt = (space: ListedSpace | null, macs: string[]): PullsAt[] => (space ? [{ mac: space.mac, id: space.id, space: space.id }] : macs.map((mac) => ({ mac, id: ALL, space: null })));
export const keptAt = (folder: ListedFolder): PullsAt => ({ mac: folder.mac, id: folder.id, space: folder.space });

const pulls = (at: PullsAt, command: SpaceCommand, fail: string) => {
  touched.set(new Set([...touched.get(), keyOf(at)]));
  haptic.select();
  return change(at.mac, command, fail);
};

/** A Pull requests folder's own menu: its filter, drafts, Refresh and dismissed ones. */
export function pullsChoices(ats: PullsAt[], pullPrefs: Lists["pullPrefs"], again: () => void): Choice[] {
  const prefs = ats.map((at) => pullPrefs[at.mac]?.[at.id] ?? PULL_PREFS);
  const gone = prefs.reduce((n, each) => n + Object.keys(each.dismissed).length, 0);
  const send = (command: (id: string) => SpaceCommand) => ats.forEach((at) => void pulls(at, command(at.id), "Couldn't change the folder"));
  const { filter, includeDrafts } = prefs[0] ?? PULL_PREFS;
  return [
    { label: "Filter", icon: "Filter", run: () => {}, sub: PULL_FILTERS.map((each) => ({ label: each.label, on: each.value === filter, run: () => send((id) => pullCommands.filter(id, each.value)) })) },
    { label: "Show drafts", on: includeDrafts, run: () => send((id) => pullCommands.drafts(id, !includeDrafts)) },
    { label: "Refresh", icon: "Reload", run: () => (haptic.soft(), again()) },
    ...(gone ? [{ label: `Restore ${gone} dismissed`, icon: "Eye", run: () => send(pullCommands.restore) }] : []),
  ];
}

const TONES: Record<PullTone, string> = { bad: color.destructive!, warn: color.warning!, good: color.success!, quiet: color.faintForeground! };

/** A pull request: its state, title, and what's most urgent about it; a tap opens it, held, what can be done. */
export const PullRow = memo(function PullRow({ pull, indent, live }: { pull: ListedPull; indent: number; live: boolean }) {
  const look = PR_LOOK[pull.state === "open" && pull.draft ? "draft" : pull.state];
  const badge = pullBadge(pull);
  const { at: { mac }, chat } = pull;
  const menu: Choice[] = [
    ...(chat ? [{ label: "Open its chat", icon: "Chat", run: () => (focus(mac), goPrChat(chat.id, chat.title)) }] : []),
    { label: `Open on ${pull.ref.split("/")[0]}`, icon: "ExternalLink", run: () => void Linking.openURL(pull.url) },
    { label: "Dismiss", icon: "X", cut: true, run: () => void pulls(pull.at, pullCommands.dismiss(pull.at.id, pull), "Couldn't dismiss it") },
  ];
  return (
    <Held menu={live ? menu : undefined}>
      <Pressable accessibilityRole="button" accessibilityLabel={[pull.title, badge.label].join(", ")} disabled={!live} onPress={() => (haptic.soft(), openPr(mac, pull.ref))} style={({ pressed }) => [st.row, { paddingLeft: sp(2) + indent * sp(6) }, pressed && st.pressed]}>
        <look.Icon width={17} height={17} color={colorOf(look.tint.replace("text-", ""))} />
        <Text style={[st.chatTitle, { flex: 1, minWidth: 0 }]} numberOfLines={1}>{pull.title}</Text>
        {badge.label === "Running" ? <Spin><SidebarSpinner width={12} height={12} color={color.mutedForeground} /></Spin> : null}
        <Text style={[st.count, { color: TONES[badge.tone] }]}>{badge.label}</Text>
      </Pressable>
    </Held>
  );
});

/** A quiet line among a folder's rows: more to load, none, or why the last read failed. */
export const QuietRow = ({ words, indent, press }: { words: string; indent: number; press?: () => void }) => (
  <Pressable accessibilityRole={press ? "button" : "text"} disabled={!press} onPress={() => (haptic.soft(), press?.())} style={({ pressed }) => [st.row, { paddingLeft: sp(2) + indent * sp(6) }, pressed && st.pressed]}>
    <Text style={st.snippet} numberOfLines={1}>{words}</Text>
  </Pressable>
);

/** What fills a live folder, in its icon's place. */
export const liveIcon = (kind: Live["kind"]) => (kind === "pulls" ? <PullRequestOpen width={17} height={17} color={color.mutedForeground} /> : <Clock width={17} height={17} color={color.mutedForeground} />);

export type LiveMark = "trouble" | "needs" | "working" | null;
export const troubled = (pulls: ListedPull[]): LiveMark => (pulls.some(inTrouble) ? "trouble" : null);

/**
 * Closed, what's most pressing in a folder, as the desktop's: its pull requests' trouble (TroubleMark), its schedules'
 * stand (StandMark), else its chats' one mark (`Rolled`).
 */
export const LiveEnd = ({ mark, rows }: { mark?: LiveMark; rows?: Listed[] }) => (
  <>
    {mark === "trouble" ? (
      <View accessible accessibilityRole="image" accessibilityLabel="Conflicts or failing checks"><Warning className="size-icon-sm text-warning" /></View>
    ) : mark === "needs" ? (
      <View accessible accessibilityRole="image" accessibilityLabel={SCHEDULE_WORDS.waits}><HandRaised className="size-icon-md text-group-yellow" /></View>
    ) : mark === "working" ? (
      <View accessible accessibilityRole="image" accessibilityLabel="Running"><Spin><SidebarSpinner className="size-icon-md text-foreground" /></Spin></View>
    ) : rows ? (
      <Rolled rows={rows} />
    ) : null}
  </>
);
