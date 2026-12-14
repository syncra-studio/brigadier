// A reply's refs, as the desktop's thread/refs.tsx draws them: a word remarkRefs marked is a PR the session's card
// lists, a `/` command its composer lists, another session, or a file or folder Rust's `paths` finds, where the answer
// names it; anything else stays the word [D251]. Phone-only: a command's chip opens nothing (its source is the Mac's); a
// folder opens in Files at it, one outside the checkout in This computer's browser (no Finder here); a file opens read
// only, in the checkout's reader (FileSheet) where the Mac says it reads that same file (`opens`), else, and an image
// anywhere, through the reply's copy (ReplyImages): an image in its viewer, any other file in its sheet [D146].
import { useNavigation } from "@react-navigation/native";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Text } from "react-native";
import { openLink } from "../browser/links";
import { LINE, pathsSeen, refPaths, sawPaths, subscribePaths } from "../../../app/shared/markdown";
import type { Pr as PullRequest, Row as SessionRow } from "../../../app/shared/rows";
import { SIDEBAR_WORDS } from "../../../app/shared/words";
import { Chat, File, Folder, PR_LOOK } from "../../../app/ui/src/icons";
import { WorkerGlyph } from "../../../app/ui/src/icons/worker-glyphs";
import { CommandIcon } from "../compose/KindIcons";
import { COMMAND_TONES } from "../compose/KindIcons";
import { type Command, listedOf } from "../compose/Menus";
import { canned } from "../compose/state";
import { ask } from "../link";
import { lists, openThread, thread } from "../mac/mac";
import { sheet } from "../sheets/open";
import { color, colorOf } from "../theme";
import { RowIcon } from "./rows/parts";
import { ViewImage } from "./view-image";

/** A `paths` hit as the phone gets it: no Mac path but an outside one's, which only power (e) lets it see (D81). */
type Hit = { path: string; at?: string; folder: boolean; image: boolean; outside?: boolean; opens?: boolean };
type RefScopeValue = {
  owner: string | undefined;
  found: Record<string, Hit>;
  commands: ReadonlyMap<string, Command>;
  rows: ReadonlyMap<string, SessionRow>;
  prs: ReadonlyMap<number, PullRequest>;
  openSession: (id: string, title: string) => void;
};
const RefScope = createContext<RefScopeValue | null>(null);
/** The phone's `paths` asks, one at a time: the Mac answers a device's second while one runs with `busy`. */
let asking: Promise<unknown> = Promise.resolve();

const askedFor = new Map<string, Set<string>>();
/** Finished `done` lookups already refreshed once per session+path so scrolling/reopening never spams `paths` RPCs. */
const doneAsked = new Map<string, Set<string>>();

/** An answer's files and folders, resolved live as it streams and refreshed once whole, as the desktop's AnswerRefs. */
export function AnswerRefs({ text, done, children }: { text: string; done: boolean; children: ReactNode }) {
  const owner = useSyncExternalStore(thread.subscribe, () => thread.get()?.id);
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
      // Asked again a second on while `busy`: a lookup from before a reconnect still holds this phone's turn.
      const mac = async () => {
        while (liveRef.current) {
          const reply = await ask({ op: "paths", owner: who, paths });
          if (reply.error !== "busy") return reply;
          await new Promise((wake) => setTimeout(wake, 1000));
        }
        return null;
      };
      const next = sample ? Promise.resolve(sample) : asking.then(mac);
      if (!sample) asking = next.catch(() => {});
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
  const cmdMap = useMemo(() => {
    const out = new Map<string, Command>();
    for (const cmd of listed ?? []) {
      out.set(cmd.label, cmd);
      if (cmd.label.startsWith("/")) out.set(cmd.label.slice(1), cmd);
    }
    return out;
  }, [listed]);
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

function renderRef(
  word: string,
  label: ReactNode | undefined,
  plain: ReactNode,
  owner: string | undefined,
  pr: PullRequest | null,
  command: Command | undefined,
  row: SessionRow | null,
  hit: Hit | undefined,
  view: ((path: string) => void) | null,
  openSession: (id: string, title: string) => void,
) {
  if (!owner) return plain;
  if (pr) {
    const { Icon, tint } = PR_LOOK[pr.state === "open" && pr.draft ? "draft" : pr.state];
    const url = pr.url;
    return (
      <Text style={{ color: color.link }} accessibilityRole="link" accessibilityHint={pr.title} onPress={url ? () => openLink(url, owner) : undefined}>
        <RowIcon icon={Icon} tint={colorOf(tint.replace("text-", ""))} />#{pr.number}
      </Text>
    );
  }
  if (command) {
    return (
      <Text style={{ color: COMMAND_TONES[command.kind] }}>
        <CommandIcon command={command} sm />
        {command.label}
      </Text>
    );
  }
  const browse = hit?.folder ? () => sheet.set(hit.outside ? { kind: "files", id: owner, mac: hit.at ?? hit.path } : { kind: "files", id: owner, at: hit.path.replace(/\/+$/, "") }) : undefined;
  if (hit?.folder && !hit.outside) {
    return (
      <Text style={{ color: color.link }} accessibilityRole="link" onPress={browse}>
        <RowIcon icon={Folder} />
        {hit.path.slice(hit.path.lastIndexOf("/") + 1)}
      </Text>
    );
  }
  if (hit) {
    const copy = view && (() => view(hit.path));
    const open = hit.folder ? browse : hit.opens && !hit.image && !hit.outside ? () => sheet.set({ kind: "file", id: owner, path: hit.path }) : copy;
    return <FileRef word={label ?? word} open={open ?? undefined} />;
  }
  if (!row) return plain;
  const title = row.title || SIDEBAR_WORDS.untitled;
  return (
    <Text style={{ color: color.link }} accessibilityRole="link" onPress={() => openSession(row.id, title)}>
      {row.worker ? <WorkerGlyph id={row.id} className="size-icon-sm" /> : <RowIcon icon={Chat} tint={color.link} />}
      {title}
    </Text>
  );
}

/** Fallback for Markdown rendered outside AnswerRefs (e.g. user bubbles, PR descriptions). */
function StandaloneRefWord({ word, label, plain }: { word: string; label?: ReactNode; plain: ReactNode }) {
  const owner = useSyncExternalStore(thread.subscribe, () => thread.get()?.id);
  const isPr = /^#\d+$/.test(word);
  const pr = useSyncExternalStore(lists.subscribe, () => {
    if (!owner || !isPr) return null;
    const { rows, projects } = lists.get();
    const row = rows.find((each) => each.id === owner);
    if (projects.find((project) => project.id === row?.project)?.kind === "folder") return null;
    const hits = row?.prs?.prs.filter((each) => each.number === Number(word.slice(1))) ?? [];
    return hits.length === 1 ? hits[0]! : null;
  });
  const row = useSyncExternalStore(lists.subscribe, () => {
    if (!owner || isPr || word === owner) return null;
    return lists.get().rows.find((each) => each.id === word) ?? null;
  });
  const listed = useSyncExternalStore(listedOf.subscribe, () => (owner ? listedOf.get().get(owner) : undefined));
  const view = useContext(ViewImage);
  const navigation = useNavigation<{ push: (screen: "thread", params: { id: string; title: string }) => void }>();
  const command = listed?.find((each) => each.label === word || each.label === `/${word}`);
  return renderRef(word, label, plain, owner, isPr ? pr : null, command, row, undefined, view, (id, title) => {
    openThread(id);
    navigation.push("thread", { id, title });
  });
}

/** `label`: a link's words, where it is one. Uses lifted AnswerRefs context when available to avoid per-span store subscriptions. */
export function RefWord({ word, label, plain }: { word: string; label?: ReactNode; plain: ReactNode }) {
  const scope = useContext(RefScope);
  const view = useContext(ViewImage);
  if (!scope) return <StandaloneRefWord word={word} label={label} plain={plain} />;
  const { owner, found, commands, rows, prs, openSession } = scope;
  if (!owner) return plain;
  const isPr = /^#\d+$/.test(word);
  const pr = isPr ? (prs.get(Number(word.slice(1))) ?? null) : null;
  const command = isPr ? undefined : commands.get(word);
  const row = !isPr && word !== owner ? (rows.get(word) ?? null) : null;
  const hit = row || isPr ? undefined : found[word.replace(LINE, "")];
  return renderRef(word, label, plain, owner, pr, command, row, hit, view, openSession);
}
