// A reply's refs, as the desktop's thread/refs.tsx draws them: a word remarkRefs marked is a PR the session's card
// lists, a `/` command its composer lists, another session, or a file or folder Rust's `paths` finds, where the answer
// names it; anything else stays the word [D251]. Phone-only: a command's chip opens nothing (its source is the Mac's); a
// folder opens in Files at it, one outside the checkout in This computer's browser (no Finder here); a file opens read
// only, in the checkout's reader (FileSheet) where the Mac says it reads that same file (`opens`), else, and an image
// anywhere, through the reply's copy (ReplyImages): an image in its viewer, any other file in its sheet [D146].
import { useNavigation } from "@react-navigation/native";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Text } from "react-native";
import { pathsSeen, refPaths, sawPaths, subscribePaths } from "../../../app/shared/markdown";
import { commandsByLabel, hitOf, lineOf, prNumber } from "../../../app/shared/refs";
import type { Pr as PullRequest, Row as SessionRow } from "../../../app/shared/rows";
import { SIDEBAR_WORDS } from "../../../app/shared/words";
import { Chat, File, Folder, PR_LOOK } from "../../../app/ui/src/icons";
import { WorkerGlyph } from "../../../app/ui/src/icons/worker-glyphs";
import { CommandIcon } from "../compose/KindIcons";
import { COMMAND_TONES } from "../compose/KindIcons";
import { type Command, listedOf } from "../compose/Menus";
import { canned } from "../compose/state";
import { ask } from "../link";
import { lists, openThread } from "../mac/mac";
import { sheet } from "../sheets/open";
import { color, colorOf } from "../theme";
import { RowIcon } from "./rows/parts";
import { useThreadSession } from "./session-context";
import { ViewImage } from "./view-image";

/** A `paths` hit as the phone gets it: no Mac path but an outside one's, which only power (e) lets it see (D81). */
export type Hit = { path: string; at?: string; folder: boolean; image: boolean; outside?: boolean; opens?: boolean };
type RefScopeValue = {
  owner: string | undefined;
  found: Record<string, Hit | null>;
  commands: ReadonlyMap<string, Command>;
  rows: ReadonlyMap<string, SessionRow>;
  prs: ReadonlyMap<number, PullRequest>;
  openSession: (id: string, title: string) => void;
};
const RefScope = createContext<RefScopeValue | null>(null);
/** The phone's `paths` asks, one at a time: the Mac answers a device's second while one runs with `busy`. */
let asking: Promise<unknown> = Promise.resolve();
/** Asked again a second on while `busy`: a lookup from before a reconnect still holds this phone's turn. None once not `live`. */
export function askPaths(owner: string, paths: readonly string[], live: () => boolean) {
  const next = asking.then(async () => {
    while (live()) {
      const reply = await ask({ op: "paths", owner, paths });
      if (reply.error !== "busy") return reply;
      await new Promise((wake) => setTimeout(wake, 1000));
    }
    return null;
  });
  asking = next.catch(() => {});
  return next;
}

const askedFor = new Map<string, Set<string>>();
/** Finished `done` lookups already refreshed once per session+path so scrolling/reopening never spams `paths` RPCs. */
const doneAsked = new Map<string, Set<string>>();

/** An answer's files and folders, resolved live as it streams and refreshed once whole, as the desktop's AnswerRefs. */
export function AnswerRefs({ text, done, children }: { text: string; done: boolean; children: ReactNode }) {
  const owner = useThreadSession().id || undefined;
  const { ready, rows, projects } = useSyncExternalStore(lists.subscribe, lists.get);
  const listed = useSyncExternalStore(listedOf.subscribe, () => (owner ? listedOf.get().get(owner) : undefined));
  const found = useSyncExternalStore(subscribePaths, () => pathsSeen<Hit>(owner));
  const [sampleFound, setSampleFound] = useState<Record<string, Hit> | null>(null);
  const navigation = useNavigation<{ push: (screen: "thread", params: { id: string; title: string }) => void }>();
  const openSession = useCallback(
    (id: string, title: string) => {
      openThread(id);
      navigation.push("thread", { id, title });
    },
    [navigation],
  );
  const latest = useRef({ owner, text, ready });
  latest.current = { owner, text, ready };
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const liveRef = useRef(true);
  useEffect(() => {
    liveRef.current = true;
    return () => {
      liveRef.current = false;
      clearTimeout(timer.current);
      timer.current = undefined;
    };
  }, [owner]);
  useEffect(() => {
    if (!owner || !ready) return;
    const run = (who: string, body: string, final: boolean) => {
      const all = refPaths(body);
      if (!all.length) return;
      const seenMap = final ? doneAsked : askedFor;
      let asked = seenMap.get(who);
      if (!asked) seenMap.set(who, (asked = new Set()));
      const paths = all.filter((path) => !asked.has(path));
      if (!paths.length) return;
      for (const path of paths) asked.add(path);
      // A sample screen's canned answer, else the Mac's.
      const sample = canned.reply?.(["paths", who]);
      const next = sample ? Promise.resolve(sample) : askPaths(who, paths, () => liveRef.current);
      void next.then((reply) => {
        if (!reply?.ok) {
          for (const path of paths) asked.delete(path);
          return;
        }
        if (sample) {
          if (liveRef.current) setSampleFound(reply.found);
        } else sawPaths(who, paths, reply.found);
      }, () => {
        for (const path of paths) asked.delete(path);
      });
    };
    if (done) {
      clearTimeout(timer.current);
      timer.current = undefined;
      run(owner, text, true);
      return;
    }
    if (timer.current !== undefined) return;
    timer.current = setTimeout(() => {
      timer.current = undefined;
      const now = latest.current;
      if (now.owner && now.ready) run(now.owner, now.text, false);
    }, 300);
  }, [owner, text, done, ready]);
  const rowMap = useMemo(() => {
    const out = new Map<string, SessionRow>();
    for (const r of rows) out.set(r.id, r);
    return out;
  }, [rows]);
  const prMap = useMemo(() => {
    const out = new Map<number, PullRequest>();
    if (!owner) return out;
    const row = rowMap.get(owner);
    if (!row || projects.find((project) => project.id === row.project)?.kind === "folder") return out;
    const counts = new Map<number, number>();
    for (const pr of row.prs?.prs ?? []) counts.set(pr.number, (counts.get(pr.number) ?? 0) + 1);
    for (const pr of row.prs?.prs ?? []) if (counts.get(pr.number) === 1) out.set(pr.number, pr);
    return out;
  }, [owner, rowMap, projects]);
  const cmdMap = useMemo(() => commandsByLabel(listed), [listed]);
  const scope = useMemo<RefScopeValue>(
    () => ({ owner, found: sampleFound ?? found, commands: cmdMap, rows: rowMap, prs: prMap, openSession }),
    [owner, sampleFound, found, cmdMap, rowMap, prMap, openSession],
  );
  return <RefScope.Provider value={scope}>{children}</RefScope.Provider>;
}

/** A file the answer names: the desktop's blue link with a file icon [D113]. */
const FileRef = ({ word, open }: { word: ReactNode; open?: () => void }) => (
  <Text style={{ color: color.chatLink }} accessibilityRole={open ? "link" : undefined} onPress={open}>
    <RowIcon icon={File} tint={color.chatLink} />
    {word}
  </Text>
);

/**
 * A word remarkRefs marked, a whole inline code or a link's target (`label` its words): its ref when the answer's
 * session knows it, else `plain`; outside an answer (the user's bubble, a thought, a PR's text) always `plain`, as the desktop's.
 */
export function RefWord({ word, label, plain }: { word: string; label?: ReactNode; plain: ReactNode }) {
  const scope = useContext(RefScope);
  const view = useContext(ViewImage);
  const owner = scope?.owner;
  if (!scope || !owner) return plain;
  const number = prNumber(word);
  if (number !== null) {
    const pr = scope.prs.get(number);
    if (!pr) return plain;
    const { Icon, tint } = PR_LOOK[pr.state === "open" && pr.draft ? "draft" : pr.state];
    // In its sheet, as the desktop opens its tab.
    return (
      <Text style={{ color: color.link }} accessibilityRole="link" accessibilityHint={pr.title} onPress={() => sheet.set({ id: owner, kind: "pr", pr })}>
        <RowIcon icon={Icon} tint={colorOf(tint.replace("text-", ""))} />#{pr.number}
      </Text>
    );
  }
  const command = scope.commands.get(word);
  if (command) {
    return (
      <Text style={{ color: COMMAND_TONES[command.kind] }}>
        <CommandIcon command={command} sm />
        {command.label}
      </Text>
    );
  }
  // Any session the Mac lists: a worker's `w…` id too.
  const row = word !== owner ? scope.rows.get(word) : undefined;
  if (row) {
    const title = row.title || SIDEBAR_WORDS.untitled;
    return (
      <Text style={{ color: color.link }} accessibilityRole="link" onPress={() => scope.openSession(row.id, title)}>
        {row.worker ? <WorkerGlyph id={row.id} className="size-icon-sm" /> : <RowIcon icon={Chat} tint={color.link} />}
        {title}
      </Text>
    );
  }
  const hit = hitOf(scope.found, word);
  if (!hit) return plain;
  const browse = () => sheet.set(hit.outside ? { kind: "files", id: owner, mac: hit.at ?? hit.path } : { kind: "files", id: owner, at: hit.path.replace(/\/+$/, "") });
  if (hit.folder && !hit.outside) {
    return (
      <Text style={{ color: color.link }} accessibilityRole="link" onPress={browse}>
        <RowIcon icon={Folder} />
        {hit.path.slice(hit.path.lastIndexOf("/") + 1)}
      </Text>
    );
  }
  const copy = view && (() => view(hit.at ?? hit.path));
  const line = lineOf(word);
  const open = hit.folder ? browse : hit.opens && !hit.image && !hit.outside ? () => sheet.set({ kind: "file", id: owner, path: hit.path, line }) : copy;
  return <FileRef word={label ?? word} open={open ?? undefined} />;
}
