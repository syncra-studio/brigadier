// The sessions list's live folders, as the desktop's (app/ui/src/sidebar/live-pulls.tsx): each computer's reads of their
// pull requests, and the rows they're drawn with. A schedule's runs need no read: they're chats the list has.
import { memo, useEffect, useMemo, useReducer, useRef, useSyncExternalStore } from "react";
import { AppState, Linking, Pressable, Text, View } from "react-native";
import { byUrgency, dismissArgs, inTrouble, LOOK_MS, type LivePull, livePulls, mergePullUnits, parsePullRead, PULL_FILTERS, PULL_PREFS, pullBadge, pullReadKey, pullReads, pullsQuery, type PullTone, staleWords } from "../../../app/shared/live-folders";
import { ownPulls, pickedScope, pullChats, pullRepos, type RepoScope } from "../../../app/shared/live-pulls";
import type { Live, PullFolderPrefs } from "../../../app/shared/spaces";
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
import { sendSpaceCmd } from "./spaces";

/** Where a folder's filter and dismissed are kept: its computer, and its own id or its space's ("all": the Inbox's). */
export type PullsAt = { mac: string; id: string; space: string | null };
export type ListedPull = LivePull & { at: PullsAt; project?: string; chat?: Listed };
export type PullsRead = { pulls: ListedPull[]; stale: string | null; read: boolean };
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

/** When each of a search's rows was read, so a chat's newer read of one wins. */
const rowAtOf = (mac: string, spec: string) => {
  const { units, rowAts } = readerOf(mac), { queries, account } = parsePullRead(spec);
  return mergePullUnits(spec, queries.map((query) => pullReadKey(query, account)), units, rowAts).rowAt;
};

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
    const offs = [about.subscribe(redraw), touched.subscribe(redraw), ...[...macs].map((mac) => readerOf(mac).all.subscribe(redraw))];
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
    const reposOf = (at: PullsAt) => pullRepos(prefsOf(at), about.get()[at.mac]?.projects ?? [], (id) => inside(at, places.get(`${at.mac}:${id}`) ?? ""));
    const queryOf = (at: PullsAt) => (about.get()[at.mac] ? pullsQuery(prefsOf(at), reposOf(at), prefsOf(at).project === "all") : null);
    const projectOf = (mac: string, ref: string) => {
      const path = `/${ref.split("#")[0]!.toLowerCase()}`;
      return about.get()[mac]?.projects.find(({ repos }) => repos.some((repo) => path.endsWith(`/${repo.toLowerCase()}`)))?.id;
    };
    const reads: LiveReads = {
      pulls(ats) {
        const by = new Map<string, ListedPull>();
        let stale: string | null = null;
        let read = true;
        for (const at of ats) {
          const query = queryOf(at);
          const found = query ? readerOf(at.mac).all.get()[query] : undefined;
          const prefs = prefsOf(at), its = about.get()[at.mac];
          const chats = pullChats(rows.filter((row) => row.mac === at.mac), prefs, pickedScope(prefs, its?.projects), (row) => inside(at, spaceKeyOfRow(row)));
          for (const pull of livePulls(chats, found?.prs ?? [], prefs, { rowAt: query ? rowAtOf(at.mac, query) : undefined, own: ownPulls(prefs, reposOf(at), its?.accountKeys), wholeAt: found?.next ? null : found?.okAt })) {
            const key = pull.ref.toLowerCase();
            // One on two computers is shown once, from the first with a chat of it.
            if (!by.has(key) || (pull.session && !by.get(key)!.session)) by.set(key, { ...pull, at, project: projectOf(at.mac, pull.ref), chat: pull.session ? chats.find((row) => row.id === pull.session) : undefined });
          }
          stale ??= staleWords(found?.authIssue, found?.error);
          read &&= Boolean(its && (!query || found));
        }
        return { pulls: [...by.values()].sort(byUrgency), stale, read };
      },
      auto: (ats) => ats.filter((at) => about.get()[at.mac]?.auto && !folders.some((each) => each.mac === at.mac && each.live?.kind === "pulls" && each.space === at.space)),
    };
    return { reads, queryOf };
  }, [rev, rows, projects, folders, pullPrefs, spaceKeyOfRow, spaceKeyOfProject]);

  const kept = folders.filter((each) => each.live?.kind === "pulls" && `${each.mac}:${each.space}` === slide).map(keptAt);
  const auto = slideSpace?.hidden_live?.includes("pulls") ? [] : reads.auto(autoAt(slideSpace, [...macs]));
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
export const stays = (ats: PullsAt[]) => ats.some((at) => touched.get().has(keyOf(at)));

const pulls = (at: PullsAt, args: string[], fail: string) => {
  touched.set(new Set([...touched.get(), keyOf(at)]));
  haptic.select();
  return sendSpaceCmd(at.mac, ["folder", "pulls", at.id, ...args], fail);
};

/** A Pull requests folder's own menu: its filter, drafts and dismissed ones; the Inbox's, on each computer. */
export function pullsChoices(ats: PullsAt[], pullPrefs: Lists["pullPrefs"]): Choice[] {
  const prefs = ats.map((at) => pullPrefs[at.mac]?.[at.id] ?? PULL_PREFS);
  const gone = prefs.reduce((n, each) => n + Object.keys(each.dismissed).length, 0);
  const send = (args: string[]) => ats.forEach((at) => void pulls(at, args, "Couldn't change the folder"));
  const { filter, includeDrafts } = prefs[0] ?? PULL_PREFS;
  return [
    { label: "Filter", icon: "Filter", run: () => {}, sub: PULL_FILTERS.map((each) => ({ label: each.label, on: each.value === filter, run: () => send(["filter", each.value]) })) },
    { label: "Show drafts", on: includeDrafts, run: () => send(["drafts", includeDrafts ? "off" : "on"]) },
    ...(gone ? [{ label: `Restore ${gone} dismissed`, icon: "Eye", run: () => send(["restore", ALL]) }] : []),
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
    { label: "Dismiss", icon: "X", cut: true, run: () => void pulls(pull.at, dismissArgs(pull), "Couldn't dismiss it") },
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

/** A quiet line among a folder's rows: none, or why the last read failed. */
export const QuietRow = ({ words, indent }: { words: string; indent: number }) => (
  <View style={[st.row, { paddingLeft: sp(2) + indent * sp(6) }]}>
    <Text style={st.snippet} numberOfLines={1}>{words}</Text>
  </View>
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
