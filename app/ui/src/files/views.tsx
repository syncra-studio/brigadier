// A Files tab, on the on-screen checkout's Rust reads [D1002]: the tree's
// listing, marks and filename search, and an ignored folder's contents.
import { useCallback, useEffect, useRef, useState } from "react";

import { showToast } from "../components/toast";
import { ask, useDaemonStatus } from "../daemon";
import { useStart } from "../home/start";
import { keep, sourceArgs, type Target, useGit } from "../panel/git";
import { HOME } from "../shell/tab-store";
import { FileTree, filters, type OnOpen } from "./tree";
import type { ChangeMarks, FileList, FolderEntry, Listing } from "./types";

/** How often the listing and opened ignored folders are read again while shown: the watch leaves ignored files out [D1002]. */
const IGNORED_MS = 3000;
const NO_MARKS: ChangeMarks = { files: {}, folders: {} };

// Each checkout's last listing, shown at once on coming back to it while it's listed again, as the checkout's git read is (panel/git.ts) [D1258].
const kept = new Map<string, { listing: Listing; marks: ChangeMarks }>();

type Read = { list: FileList; marks: ChangeMarks };

/**
 * Rust's read of the repos in `asked` over `last`: a folder chat's other repos keep their last read until they're
 * opened [D892]; a changed set of repos drops them. Anything else is the read itself.
 */
function over(last: Read | undefined, next: Read, asked: readonly string[]): Read {
  if (!last || !next.list.repos || last.list.repos?.join("\n") !== next.list.repos.join("\n")) return next;
  const stale = (path: string) => !asked.some((repo) => path.startsWith(`${repo}/`));
  const paths = (old: string[], add: string[]) => [...old.filter(stale), ...add];
  const marks = <T,>(old: Record<string, T>, add: Record<string, T>) => ({ ...Object.fromEntries(Object.entries(old).filter(([path]) => stale(path))), ...add });
  return {
    // Which repo was cut short isn't kept: a cut stays noted until the repos change.
    list: { ...next.list, files: paths(last.list.files, next.list.files), ignored: paths(last.list.ignored, next.list.ignored), truncated: next.list.truncated || last.list.truncated },
    marks: { files: marks(last.marks.files, next.marks.files), folders: marks(last.marks.folders, next.marks.folders) },
  };
}

/** Whose files `owner`'s Files reads: none until the watch is on it [D1258]. A folder chat's watch is one of its repos, `<owner>@<repo>` [D494]; its Files are all its repos, the chat's own [D776]. */
function filesTarget(watched: Target | null, owner: string): Target | null {
  return watched && ("session" in watched ? (watched.session.split("@")[0] === owner ? { session: owner } : null) : owner === HOME ? watched : null);
}

/** Reads `owner`'s listing ahead while Files is closed, so it opens on it at once; a folder chat's every repo too [D881]. */
export function useFilesAhead(owner: string, skip: boolean): void {
  const { target: watched } = useGit(owner);
  const { daemon } = useDaemonStatus();
  const target = filesTarget(watched, owner);
  const key = target && JSON.stringify(target);
  const starting = useStart(owner)?.asking === true;
  useEffect(() => {
    if (skip || !target || !key || !daemon || starting || kept.has(key)) return;
    const read = (repos: string[]) =>
      ask({ op: "run", args: sourceArgs(target, "files", ...repos) }, (reply) => {
        if (!reply.ok) return;
        const { marks, ...list } = reply.list;
        keep(kept, key, { listing: { state: "listed", list }, marks });
        if (list.repos?.length && !repos.length) read(list.repos);
      });
    read([]);
  }, [key, daemon, starting, skip]);
}

/** `active`: on screen; behind another tab it stays as it was, reading nothing. `tab`: its tab, which keeps its filter and open folders. */
export function FilesView({ owner, tab, active, shown = null, onOpen }: { owner: string; tab: string; active: boolean; shown?: string | null; onOpen: OnOpen }) {
  const { target: watched, version } = useGit(owner);
  const online = useDaemonStatus().daemon;
  const daemon = active ? online : null;
  // Mounted on a switch, this view renders once before the watch moves to its owner: another checkout's, never read here [D1258].
  const target = filesTarget(watched, owner);
  const key = target && JSON.stringify(target);
  const [listing, setListing] = useState<Listing>(() => (key && kept.get(key)?.listing) || { state: "loading" });
  const [marks, setMarks] = useState<ChangeMarks>(() => (key && kept.get(key)?.marks) || NO_MARKS);
  const [loaded, setLoaded] = useState<Record<string, FolderEntry[]>>({});
  // Set in the render, not an effect, so the paint never shows the last checkout's tree or a frame of loading [D1258].
  const [listed, setListed] = useState(key);
  if (listed !== key) {
    setListed(key);
    setListing((key && kept.get(key)?.listing) || { state: "loading" });
    setMarks((key && kept.get(key)?.marks) || NO_MARKS);
    setLoaded({});
  }
  const [query, setQuery] = useState(() => filters.get(tab)?.trim() ?? "");
  const [results, setResults] = useState<string[] | null>(null);
  const asked = useRef(0);
  const [tick, setTick] = useState(0);
  // A folder chat's open repos: each read lists only them, the others keep the read ahead's until opened [D881, D892].
  const [repos, setRepos] = useState("");
  const openRepos = useCallback((next: string[]) => setRepos(next.join("\n")), []);
  // A new session's checkout isn't made until its start answers: the listing waits, loading, as the watch does [D1259].
  const starting = useStart(owner)?.asking === true;

  // Listed again on each watch read that changed something; disconnected, the last listing stays [D30].
  useEffect(() => {
    if (!target || !daemon || starting) return;
    let live = true;
    const asked = repos ? repos.split("\n") : [];
    ask({ op: "run", args: sourceArgs(target, "files", ...asked) }, (reply) => {
      if (!live || reply.error === "disconnected") return;
      if (!reply.ok) return setListing({ state: "failed", error: String(reply.error) });
      const { marks: read, ...fresh } = reply.list;
      const last = key ? kept.get(key) : undefined;
      const { list, marks: next } = over(last?.listing.state === "listed" ? { list: last.listing.list, marks: last.marks } : undefined, { list: fresh, marks: read }, asked);
      if (key) keep(kept, key, { listing: { state: "listed", list }, marks: next });
      // The same listing keeps its objects, so the tree isn't built again.
      setListing((last) => (last.state === "listed" && JSON.stringify(last.list) === JSON.stringify(list) ? last : { state: "listed", list }));
      setMarks((last) => (JSON.stringify(last) === JSON.stringify(next) ? last : next));
      // An opened ignored folder that's no longer there goes, with what was read under it.
      const roots = (list.ignored as string[]).filter((entry) => entry.endsWith("/"));
      setLoaded((last) => {
        const kept = Object.entries(last).filter(([path]) => roots.some((root) => `${path}/`.startsWith(root)));
        return kept.length === Object.keys(last).length ? last : Object.fromEntries(kept);
      });
    });
    return () => void (live = false);
  }, [key, daemon, version, tick, starting, repos]);

  const readIgnored = useCallback(
    (paths: string[]) => {
      if (!target) return;
      for (const path of paths)
        ask({ op: "run", args: sourceArgs(target, "folder", path) }, (reply) => {
          if (reply.error === "disconnected") return;
          // A folder that went goes, with what was read under it.
          setLoaded((last) =>
            reply.ok ? (JSON.stringify(last[path]) === JSON.stringify(reply.entries) ? last : { ...last, [path]: reply.entries }) : Object.fromEntries(Object.entries(last).filter(([each]) => each !== path && !each.startsWith(`${path}/`))),
          );
        });
    },
    // A new callback once reconnected, so the tree asks again for folders opened meanwhile.
    [key, daemon],
  );
  // shortcut: the listing (for a new ignored folder, which changes no status) and opened ignored folders are read again
  // every few seconds while shown; a watch of their own would be instant.
  const openFolders = Object.keys(loaded).join("\n");
  useEffect(() => {
    if (!daemon) return;
    const timer = setInterval(() => document.visibilityState === "visible" && setTick((n) => n + 1), IGNORED_MS);
    return () => clearInterval(timer);
  }, [daemon]);
  useEffect(() => {
    if (openFolders && daemon) readIgnored(openFolders.split("\n"));
  }, [openFolders, daemon, version, tick, readIgnored]);

  // The filename search, in Rust over every listed file; an answer to an older query is dropped.
  useEffect(() => {
    if (!query || !target) return setResults(null);
    const at = ++asked.current;
    ask({ op: "run", args: sourceArgs(target, "find", query) }, (reply) => {
      if (at === asked.current && reply.ok) setResults(reply.found);
    });
  }, [query, key, version]);

  // Rust keeps the path inside the checkout; a failure is a toast, as the project menu's Reveal in Finder (D1226).
  const reveal = useCallback(
    (path: string) =>
      target &&
      ask({ op: "run", args: sourceArgs(target, "reveal", path) }, (reply) => {
        if (!reply.ok) showToast(`Couldn't reveal ${path}: ${String(reply.error)}`, { tone: "error" });
      }),
    [key],
  );

  return (
    <FileTree
      scope={tab}
      listing={listing}
      marks={marks}
      loaded={loaded}
      onReadIgnored={readIgnored}
      onOpenRepos={openRepos}
      shown={shown}
      results={query ? results : null}
      onQuery={setQuery}
      onOpen={onOpen}
      onReveal={reveal}
    />
  );
}
