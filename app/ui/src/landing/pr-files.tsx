import { memo, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { EmptyState } from "../components/empty-state";
import { ErrorLine } from "../components/error-line";
import { TooltipIconButton } from "../components/icon-button";
import { NavRow } from "../components/nav";
import { Skeleton } from "../components/skeleton";
import { showToast } from "../components/toast";
import { ask } from "../daemon";
import { CheckCircle, ChevronDown, ChevronRight, Folder } from "../icons";
import { FileIcon } from "../icons/file-types";
import { Eye } from "../icons/settings";
import { Comment } from "../icons/sidebar";
import type { Sides } from "../review/diff-view";
import { type FileProps, FileSection } from "../review/file-section";
import type { DiffComment } from "../review/types";
import { SearchField } from "../settings/archived-toolbar";
import { useHost } from "./host";
import { prAct, prArgs, said } from "./pr-act";
import type { Sends } from "./pr-parts";
import { ThreadCard } from "./pr-thread";
import { FRESH_MS } from "./pr-words";
import type { PrComment, PrFiles as Files, PrThread, PullRequest } from "./pull-requests";

const NONE = () => {};
const LOOK = { numbered: true, split: false, wrap: true, words: true, columns: true };
const SPLIT = { ...LOOK, split: true };

/** The Changes options, held by the toolbar [D166]. */
export type ChangesLook = { split: boolean; tree: boolean; generated: boolean };

/** A `.gitattributes` pattern as a test on a path: `*` within a folder, `**` across them, a bare name anywhere. */
const globTest = (glob: string) => {
  const body = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*\/?/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\u0000/g, ".*").replace(/\?/g, "[^/]");
  return new RegExp(glob.includes("/") ? `^${body.replace(/^\//, "")}$` : `(^|/)${body}$`);
};

type File = Files["files"][number];
type FileNote = { side: "additions" | "deletions"; line: number; key: string; node: ReactNode };

const NO_COMMENTS: readonly DiffComment[] = [];
const EMPTY_NOTES: readonly FileNote[] = [];
// Files drawn at first and on each Load more, a page at a time [D657]: 524 diffs at once took 4 s to draw.
const PAGE = 25;
// Bounded cache of `.gitattributes` generated-file patterns per PR ref + head so tab switches don't re-query the host.
const GENERATED_CACHE_MAX = 100;
const generatedCache = new Map<string, RegExp[]>();

/**
 * A PR's Files changed, any PR's [D231, D262]: its file tree with a filter on the left, each file's diff in a card, a
 * page at a time with Load more at the end [D657]. Read from its host through Rust: when the tab is first opened, its
 * last read kept beside the page's and painted at once on the next, read again when the head moved, when it's older
 * than the watch's pace, on Check again (`tick`) and on Refresh. A file's folded lines open from both its sides, read
 * when first opened; a list the host cut says so, with the rest on the host. Reviewing is on the host or through the
 * agent [D673].
 */
export function PrFiles({
  owner,
  target,
  pr,
  tick,
  sends,
  look,
  onOpen,
  onAddToChat,
}: {
  owner: string;
  target: string;
  pr: PullRequest;
  tick: number;
  sends: Sends;
  look: ChangesLook;
  onOpen: () => void;
  onAddToChat: (comment: PrComment) => void;
}) {
  const online = !sends.offline;
  const host = useHost(owner);
  const [files, setFiles] = useState<Files | null>(null);
  const [error, setError] = useState<string | null>(null);
  const shown = useRef<Files | null>(null);
  const seen = useRef(tick);
  const at = useRef(0);
  const list = useRef<HTMLDivElement>(null);
  const prRef = useRef(pr);
  prRef.current = pr;
  const sendsRef = useRef(sends);
  sendsRef.current = sends;
  // Every file starts folded [D250]: these are the ones opened.
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const [current, setCurrent] = useState<string | null>(null);
  const [limit, setLimit] = useState(PAGE);
  const land = (next: Files) => {
    shown.current = next;
    setFiles(next);
  };
  const read = () => {
    const mine = ++at.current;
    ask({ op: "run", args: ["host", host, "files", target] }, (reply) => {
      if (at.current !== mine) return;
      if (reply.ok) {
        land(reply.files);
        setError(null);
      } else if (reply.error !== "disconnected") {
        // The last read stays on screen with why [D1009].
        setError(String(reply.error));
      }
    });
  };
  const fresh = (got: Files | null) => got && got.head === pr.head && Date.now() - got.checkedAtMs < FRESH_MS;
  useEffect(() => {
    if (!online) return;
    const forced = seen.current !== tick;
    seen.current = tick;
    if (shown.current) return void ((forced || !fresh(shown.current)) && read());
    ask({ op: "run", args: ["host", host, "files", target, "kept"] }, (reply) => {
      const kept: Files | null = reply.ok ? reply.files : null;
      if (kept && !shown.current) land(kept);
      if (!fresh(shown.current)) read();
    });
  }, [online, host, target, pr.head, tick]);

  // Viewed as pressed, until the next read says what the host kept.
  const [viewed, setViewed] = useState<Record<string, boolean>>({});
  useEffect(() => setViewed({}), [files]);
  const markViewed = useCallback((path: string, on: boolean) => {
    setViewed((now) => ({ ...now, [path]: on }));
    if (on) setOpened((now) => new Set([...now].filter((each) => each !== path)));
    prAct(on ? "viewed" : "unviewed", prRef.current, path).catch((cause: Error) => {
      setViewed((now) => ({ ...now, [path]: !on }));
      showToast(cause.message, { tone: "error" });
    });
  }, []);

  // The same for every card, so a toggle or viewed click draws only the card it changed.
  const acts = useMemo<Acts>(
    () => ({
      toggle: (path) => setOpened((now) => (now.has(path) ? new Set([...now].filter((each) => each !== path)) : new Set(now).add(path))),
      sides: (path) =>
        new Promise<Sides>((resolve, reject) =>
          ask({ op: "run", args: ["host", host, "sides", target, path] }, (reply) => {
            if (reply.ok) return resolve(reply.sides);
            showToast(`Couldn't open ${path}'s other lines: ${String(reply.error)}`, { tone: "error" });
            reject(new Error(String(reply.error)));
          }),
        ),
      markViewed,
    }),
    [host, target, markViewed],
  );

  // Generated files, as the repository's .gitattributes marks them: hidden unless the options show them.
  const genKey = pr.ref ? `${pr.ref}\n${pr.head}` : null;
  const [generated, setGenerated] = useState<RegExp[]>(() => (genKey ? (generatedCache.get(genKey) ?? []) : []));
  useEffect(() => {
    if (!genKey) return setGenerated([]);
    const cached = generatedCache.get(genKey);
    if (cached) return setGenerated(cached);
    if (!online) return;
    let live = true;
    ask({ op: "run", args: prArgs("generated", prRef.current) }, (reply) => {
      if (!reply.ok) return;
      const compiled = (reply.paths as string[]).map(globTest);
      generatedCache.delete(genKey);
      generatedCache.set(genKey, compiled);
      if (generatedCache.size > GENERATED_CACHE_MAX) generatedCache.delete(generatedCache.keys().next().value!);
      if (live) setGenerated(compiled);
    });
    return () => {
      live = false;
    };
  }, [online, genKey]);

  const shownFiles = useMemo(
    () => (files?.files ?? []).filter((file) => look.generated || !generated.some((test) => test.test(file.path))),
    [files, look.generated, generated],
  );

  // A tree pick opens its file and brings the pages up to it, if it's past those drawn so far.
  const shownFilesRef = useRef(shownFiles);
  shownFilesRef.current = shownFiles;
  const limitRef = useRef(limit);
  limitRef.current = limit;
  const go = useCallback((path: string) => {
    const at = shownFilesRef.current.findIndex((file) => file.path === path);
    const to = at >= limitRef.current ? Math.ceil((at + 1) / PAGE) * PAGE : limitRef.current;
    flushSync(() => {
      setCurrent(path);
      setOpened((now) => new Set(now).add(path));
      setLimit(to);
    });
    const card = () => list.current?.querySelector(`[data-path="${CSS.escape(path)}"]`)?.scrollIntoView({ block: "start" });
    card();
    // Again once the cards it passed have drawn, which moves it.
    requestAnimationFrame(() => requestAnimationFrame(card));
  }, []);

  const cut = files && files.total > files.files.length;
  // Each file's review threads, grouped once per PR read so memo(PrFile) keeps stable references across toggles.
  const comments = useMemo(() => new Map(pr.comments.map((comment) => [comment.id, comment])), [pr.comments]);
  const fileThreads = useMemo(() => {
    const grouped = new Map<string, { thread: PrThread; line: number | null }[]>();
    // The sent reviews' threads, then the viewer's unsent review's, which the Conversation leaves out.
    const all = [...(pr.timeline ?? []).flatMap((item) => (item.kind === "review" ? item.threads : [])), ...(pr.drafts ?? [])];
    for (const thread of all) {
      const first = comments.get(thread.comments[0] ?? "");
      if (!thread.path || !first) continue;
      let bucket = grouped.get(thread.path);
      if (!bucket) grouped.set(thread.path, (bucket = []));
      bucket.push({ thread, line: first.line });
    }
    const by = new Map<string, { notes: readonly FileNote[]; above: ReactNode; count: number }>();
    const card = (thread: PrThread) => <ThreadCard key={thread.id} pr={pr} thread={thread} comments={comments} sends={sends} onAddToChat={onAddToChat} bare />;
    for (const [path, mine] of grouped) {
      const notes: FileNote[] = [];
      const outdated: PrThread[] = [];
      for (const { thread, line } of mine) {
        if (line === null) outdated.push(thread);
        else notes.push({ side: thread.left ? "deletions" : "additions", line, key: thread.id, node: card(thread) });
      }
      const above = outdated.length > 0 ? <div className="flex flex-col gap-2 border-b border-border p-2">{outdated.map(card)}</div> : undefined;
      by.set(path, { notes: notes.length > 0 ? notes : EMPTY_NOTES, above, count: mine.length });
    }
    return by;
  }, [pr, comments, sends, onAddToChat]);

  const canView = Boolean(pr.ref);
  const canComment = Boolean(pr.ref && pr.state !== "merged" && pr.state !== "closed");
  const postComment = useCallback(
    (c: DiffComment) =>
      prAct(
        "pending",
        prRef.current,
        c.path,
        String(c.end),
        c.side === "additions" ? "RIGHT" : "LEFT",
        ...(c.start !== c.end ? [String(c.start)] : []),
        ...said(c.text),
      ).then(sendsRef.current.onChanged, (cause: Error) => {
        showToast(cause.message || `${prRef.current.host || "The host"} could not post this comment`, { tone: "error" });
        return Promise.reject(cause);
      }),
    [],
  );
  const onComment = canComment ? postComment : undefined;

  return (
    <div data-slot="pr-files" className="flex min-h-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <ErrorLine size="sm" error={files && error} className="shrink-0 px-4 py-3" />
        <div ref={list} data-slot="pr-diffs" className="flex min-h-0 flex-1 flex-col overflow-auto pb-dock">
          {!files ? (
            error ? (
              <EmptyState variant="centered" title="Changes unavailable" detail={<Button size="sm" variant="secondary" onClick={read}>Try again</Button>} className="h-full" />
            ) : (
              <FilesLoading />
            )
          ) : files.files.length === 0 ? (
            <EmptyState variant="centered" title="No changed files" className="h-full" />
          ) : (
            shownFiles.slice(0, limit).map((file) => {
              const info = fileThreads.get(file.path);
              const isViewed = viewed[file.path] ?? file.viewed === "viewed";
              return (
                <PrFile
                  key={file.path}
                  file={file}
                  collapsed={!opened.has(file.path)}
                  connected={online}
                  acts={acts}
                  split={look.split}
                  notes={info?.notes ?? EMPTY_NOTES}
                  above={info?.above}
                  threadCount={info?.count ?? 0}
                  canView={canView}
                  isViewed={isViewed}
                  onComment={onComment}
                />
              );
            })
          )}
          {files && limit < shownFiles.length && (
            <Button variant="soft" size="sm" className="m-4 self-start" onClick={() => setLimit((now) => now + PAGE)}>
              Load more
            </Button>
          )}
          {cut && (
            <p className="px-4 text-sm text-muted-foreground">
              Showing {files.files.length} of {files.total} files ·{" "}
              <button type="button" className="cursor-pointer underline-offset-2 hover:underline" onClick={onOpen}>
                See the rest on {pr.host || "the host"}
              </button>
            </p>
          )}
        </div>
      </div>
      {look.tree && <FileTree files={shownFiles} current={current} onPick={go} />}
    </div>
  );
}

type Acts = { toggle: (path: string) => void; sides: (path: string) => Promise<Sides>; markViewed: (path: string, on: boolean) => void };

/** One file's card, drawn again only when its own fold, connection, viewed state, threads or look change. */
const PrFile = memo(function PrFile({
  file,
  collapsed,
  connected,
  acts,
  split,
  notes,
  above,
  threadCount,
  canView,
  isViewed,
  onComment,
}: {
  file: File;
  collapsed: boolean;
  connected: boolean;
  acts: Acts;
  split: boolean;
  notes: readonly FileNote[];
  above?: ReactNode;
  threadCount: number;
  canView: boolean;
  isViewed: boolean;
  onComment?: FileProps["onComment"];
}) {
  const onToggle = useCallback(() => acts.toggle(file.path), [acts, file.path]);
  const onSides = useCallback(() => acts.sides(file.path), [acts, file.path]);
  const threadWords = `${threadCount} comment thread${threadCount === 1 ? "" : "s"} in this file`;
  const end = (
    <span className="ms-auto flex shrink-0 items-center gap-2">
      {threadCount > 0 && (
        <span role="img" aria-label={threadWords} title={threadWords} className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-faint-foreground tabular-nums svg:size-icon-xs">
          <Comment />
          {threadCount}
        </span>
      )}
      {canView && (
        <TooltipIconButton
          tooltip={isViewed ? "Mark as unviewed" : "Mark as viewed"}
          look="round"
          aria-label={`Mark ${file.path} as ${isViewed ? "unviewed" : "viewed"}`}
          aria-pressed={isViewed}
          onClick={() => acts.markViewed(file.path, !isViewed)}
          className="text-faint-foreground hover:text-foreground"
        >
          {isViewed ? <CheckCircle className="text-success" /> : <Eye />}
        </TooltipIconButton>
      )}
    </span>
  );
  return (
    <div className={cx("border-t border-border first:border-t-0", !collapsed && "drawn-when-seen")}>
      <FileSection
        file={file}
        contents={file}
        look={split ? SPLIT : LOOK}
        notes={notes}
        above={above}
        end={end}
        onComment={onComment}
        collapsed={collapsed}
        onToggle={onToggle}
        connected={connected}
        onRetry={NONE}
        onSides={onSides}
        comments={NO_COMMENTS}
        onRemoveComment={NONE}
      />
    </div>
  );
});

function FilesLoading() {
  return (
    <div data-slot="pr-files-loading" className="flex flex-col gap-3">
      {[0, 1, 2].map((index) => (
        <Skeleton key={index} className="h-24 w-full" />
      ))}
    </div>
  );
}

type Node = { name: string; path: string; file?: File; children: Node[] };

/** The files as a folder tree: folders first, a folder holding one folder alone shown as one row (`a/b`). */
function treeOf(files: readonly File[]): Node[] {
  const root: Node = { name: "", path: "", children: [] };
  for (const file of files) {
    const parts = file.path.split("/");
    let at = root;
    parts.forEach((name, index) => {
      const path = parts.slice(0, index + 1).join("/");
      if (index === parts.length - 1) return void at.children.push({ name, path, file, children: [] });
      let next = at.children.find((child) => !child.file && child.path === path);
      if (!next) at.children.push((next = { name, path, children: [] }));
      at = next;
    });
  }
  const squash = (node: Node): Node => {
    const children = node.children.map(squash).sort((a, b) => Number(Boolean(a.file)) - Number(Boolean(b.file)) || a.name.localeCompare(b.name));
    const only = children.length === 1 && !children[0].file ? children[0] : null;
    return only && node.name ? { ...only, name: `${node.name}/${only.name}` } : { ...node, children };
  };
  return squash(root).children;
}

/** The changed files as a tree, folders folding, the filter narrowing it to the paths that hold its words; a file's row brings its diff into view. */
const FileTree = memo(function FileTree({ files, current, onPick }: { files: readonly File[]; current: string | null; onPick: (path: string) => void }) {
  const [filter, setFilter] = useState("");
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const words = filter.trim().toLowerCase();
  const tree = useMemo(() => treeOf(words ? files.filter((file) => file.path.toLowerCase().includes(words)) : files), [files, words]);
  const rows = (nodes: Node[]) =>
    nodes.map((node) => {
      if (node.file) {
        return (
          <NavRow key={node.path} data-active={current === node.path || undefined} title={node.path} onClick={() => onPick(node.path)}>
            <FileIcon name={node.path} />
            <span className="truncate">{node.name}</span>
          </NavRow>
        );
      }
      // A filter shows every folder that holds what it found.
      const open = Boolean(words) || !closed.has(node.path);
      return (
        <div key={node.path}>
          <NavRow aria-expanded={open} title={node.path} onClick={() => setClosed((now) => (now.has(node.path) ? new Set([...now].filter((each) => each !== node.path)) : new Set(now).add(node.path)))}>
            {open ? <ChevronDown /> : <ChevronRight />}
            <Folder />
            <span className="truncate">{node.name}</span>
          </NavRow>
          {open && <div className="ps-3">{rows(node.children)}</div>}
        </div>
      );
    });
  return (
    <nav aria-label="Changed files" className="flex w-72 shrink-0 flex-col gap-2 border-s border-border bg-background p-3">
      <div className="flex shrink-0">
        <SearchField label="Filter files…" value={filter} onChange={setFilter} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-dock">
        {files.length > 0 && tree.length === 0 ? <p className="px-2 py-1 text-sm text-muted-foreground">No files match</p> : rows(tree)}
      </div>
    </nav>
  );
});
