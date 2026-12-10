import { useEffect, useRef, useState } from "react";

import { showToast } from "../components/toast";
import { ask, useDaemon, useRow } from "../daemon";
import { addChip, dropChips, useChips, useCommentDraft } from "../panel/chips";
import { readFrom, sourceArgs, useGit } from "../panel/git";
import { leaveNight, useNight } from "../panel/open";
import { HOME, openFile, setTabScope } from "../shell/tab-store";
import { PrSource, type SourcePr } from "./pr-source";
import { ReviewTab } from "./review-tab";
import { captured, type FileContents, type PatchContents, type Review, type ReviewFile, type ReviewScope } from "./types";

/**
 * The Review tab on Rust's git [D1035, D1036]: the scope's files and counts first, then each file's patch, a large
 * one's when it's opened. Every watch read that changed something reads it again. Branch since base is read again
 * when the base moves, which the watch doesn't see [D1035]. A comment waits as a chip above the composer and leaves the diff once
 * it's sent [D1040]. `target`: the file it opened on, scrolled to once it's there.
 */
export function ReviewView({ owner, target, tab, kept: keptScope, active = true }: { owner: string; target?: string; tab?: string; kept?: string; active?: boolean }) {
  const git = useGit();
  const { daemon } = useDaemon();
  // Last turn first: what the agent just did (D1188). Home's Review is a project's, with no turns.
  // The tab's record keeps the one picked last [D1187].
  const own = (keptScope as ReviewScope | undefined) ?? (owner === HOME ? "uncommitted" : "last");
  const night = useNight(owner);
  const [scope, setScope] = useState<ReviewScope>(night ?? own);
  // A folder chat's repo has no captured turns: its work is on its branch [D494]. A night is all its repos'.
  const repo = git.target && "session" in git.target && git.target.session.includes("@") ? git.target.session : null;
  const fits = (next: ReviewScope): ReviewScope => (repo && next === "last" ? "branch" : next);
  useEffect(() => setScope(fits), [repo]);
  const [review, setReview] = useState<Review | null>(null);
  const [contents, setContents] = useState<ReadonlyMap<string, FileContents | PatchContents | { error: string }>>(new Map());
  // A PR picked under Pull requests: its host's diff in the scope's place [D172].
  const [pr, setPr] = useState<SourcePr | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [tick, setTick] = useState(0);
  const read = useRef(0);
  const panel = useRef<HTMLDivElement>(null);
  // The file it was last brought to: a new target brings its file into view again.
  const scrolled = useRef<string | null>(null);
  // A file opened on that Last turn doesn't hold, shown once in Uncommitted, where Source and older turns' rows have it.
  const sought = useRef<string | null>(null);
  const checkout = git.target;
  const key = checkout && JSON.stringify(checkout);
  const chips = useChips(owner);
  // A turn's start and end change Last turn and the last run with no git change to say so.
  const row = useRow(owner);
  const kept = useCommentDraft(owner, "review");
  const pendingFiles = useRef<Map<string, FileContents | PatchContents | { error: string }>>(new Map());
  const flushFilesFrame = useRef(0);
  // Expanded file paths tracked from ReviewTab so refreshes only reload open diffs.
  const expandedRef = useRef<ReadonlySet<string>>(new Set(target ? [target] : []));
  // Generation each file was last requested for, preventing duplicate review-file bursts.
  const inFlight = useRef<Map<string, number>>(new Map());
  useEffect(() => () => cancelAnimationFrame(flushFilesFrame.current), []);

  const load = (file: ReviewFile, at: number, turn = review?.turn, force = false) => {
    if (!checkout || pr || file.binary) return;
    if (!force && inFlight.current.get(file.path) === at) return;
    // Last turn's and a night's files are read between the two captures its list was read from, not a fresh one each (D1192).
    const where = captured(scope) ? (turn ? [turn.before, turn.after] : []) : [];
    if (captured(scope) && !turn) return;
    inFlight.current.set(file.path, at);
    ask({ op: "run", args: sourceArgs(checkout, "review-file", scope, ...where, file.path, ...(file.from ? [file.from] : [])) }, (reply) => {
      if (read.current !== at) return;
      const got = reply.ok ? (reply.contents.error ? { error: String(reply.contents.error) } : reply.contents) : { error: String(reply.error) };
      pendingFiles.current.set(file.path, got);
      if (!flushFilesFrame.current) {
        flushFilesFrame.current = requestAnimationFrame(() => {
          flushFilesFrame.current = 0;
          const batch = pendingFiles.current;
          if (!batch.size) return;
          pendingFiles.current = new Map();
          setContents((now) => {
            const next = new Map(now);
            for (const [p, v] of batch) next.set(p, v);
            return next;
          });
        });
      }
    });
  };

  // Another repo's diff isn't shown, or opened, under this one's loading: its paths aren't this checkout's [D776].
  useEffect(() => {
    inFlight.current.clear();
    pendingFiles.current.clear();
    setReview(null);
    setContents(new Map());
  }, [key]);

  useEffect(() => {
    if (!checkout || !daemon) return;
    const at = ++read.current;
    inFlight.current.clear();
    pendingFiles.current.clear();
    setLoading(true);
    if (pr)
      // Read as the Pull Requests page reads any PR: the repository's open PRs aren't all the session's own.
      return void ask({ op: "run", args: ["host", "@", "files", pr.ref] }, (reply) => {
        if (read.current !== at) return;
        setLoading(false);
        if (!reply.ok) return setError(String(reply.error));
        setError(null);
        setReview(reply.files);
        setContents(new Map(reply.files.files.map((file: ReviewFile & PatchContents) => [file.path, { patch: file.patch }])));
      });
    ask({ op: "run", args: sourceArgs(checkout, "review", scope) }, (reply) => {
      if (read.current !== at) return;
      setLoading(false);
      // The folder now couldn't be captured at once: what's drawn stays, and it's asked again shortly.
      if (reply.busy) return void setTimeout(() => read.current === at && setTick((n) => n + 1), 1000);
      if (!reply.ok) return setError(String(reply.error));
      const next: Review = reply.review;
      setError(null);
      setReview(next);
      // Keep only currently open non-large diffs until their fresh read lands; drop collapsed ones so expanding reloads them fresh.
      const open = expandedRef.current;
      setContents((now) => new Map([...now].filter(([path]) => open.has(path) && next.files.some((file) => file.path === path && !file.large))));
      for (const file of next.files) if (open.has(file.path) && !file.binary) load(file, at, next.turn);
    });
  }, [key, daemon, scope, pr, git.version, tick, row?.sent, row?.finished]);

  // Session checkouts already watch baseAt/baseUpstreamAt via watch.rs; only Home's project checkout needs a calm fallback poll.
  const since = scope === "branch" && owner === HOME ? review?.since : undefined;
  useEffect(() => {
    if (!checkout || !daemon || !since || !active) return;
    const timer = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      ask({ op: "run", args: sourceArgs(checkout, "since") }, (reply) => reply.ok && reply.since !== since && setTick((n) => n + 1));
    }, 30000);
    return () => clearInterval(timer);
  }, [key, daemon, since, active]);

  // Once the opened-on file is drawn (a large or binary one with no contents), it comes into view.
  useEffect(() => {
    const file = review?.files.find((each) => each.path === target);
    if (target && !file && review && captured(review.scope) && scrolled.current !== target && sought.current !== target) {
      sought.current = target;
      return show("uncommitted");
    }
    if (!target || scrolled.current === target || !file || (!file.large && !file.binary && !contents.has(target))) return;
    scrolled.current = target;
    panel.current?.querySelector(`[data-slot="review-file"][data-path="${CSS.escape(target)}"]`)?.scrollIntoView({ block: "start" });
  }, [review, contents, target]);

  // A morning card opened its night, or something else the tab's own.
  useEffect(() => {
    if (night) show(night);
    else if (scope.startsWith("night:")) show(fits(own));
  }, [night]);

  // Another scope's diff isn't shown under this one's loading or error.
  const show = (next: ReviewScope, picked: SourcePr | null = null) => {
    if (next !== night) leaveNight(owner);
    setScope(next);
    setPr(picked);
    setReview(null);
    setContents(new Map());
    setError(null);
  };

  return (
    <div ref={panel} className="flex min-h-0 flex-1 flex-col">
      <ReviewTab
      scope={scope}
      onScope={(next) => {
        show(next);
        if (tab && next !== night) setTabScope(owner, tab, next);
      }}
      review={review}
      contents={contents}
      error={error}
      loading={loading}
      connected={Boolean(daemon)}
      onRefresh={() => setTick(tick + 1)}
      onLoad={(path, force) => {
        const file = review?.files.find((each) => each.path === path);
        if (file) load(file, read.current, review?.turn, force);
      }}
      onExpanded={(paths) => {
        expandedRef.current = paths;
      }}
      onOpenIn={(path, where) => {
        // A folder chat's files are its repos', `<repo>/<path>`, as its file tab and Files name them [D776].
        const at = repo && !captured(scope) ? `${repo.slice(repo.indexOf("@") + 1)}/${path}` : path;
        const files = readFrom(checkout, owner);
        if (where === "tab" || !files) return openFile(owner, at, { preview: false });
        // The default app or Finder, as Files' Reveal in Finder asks Rust; a failure is a toast.
        ask({ op: "run", args: sourceArgs(files, where === "app" ? "open" : "reveal", at) }, (reply) => {
          if (!reply.ok) showToast(`Couldn't ${where === "app" ? "open" : "reveal"} ${path}: ${String(reply.error)}`, { tone: "error" });
        });
      }}
      comments={chips.flatMap((chip) => (chip.kind === "comment" && chip.on === "review" ? [chip.comment] : []))}
      // Home's composer starts a session and carries no chips, so its diff takes no comments.
      onComment={owner === HOME ? undefined : (comment) => addChip(owner, { kind: "comment", id: comment.id, on: "review", comment })}
      onRemoveComment={(id) => dropChips(owner, [id])}
      target={target}
      {...(owner === HOME ? {} : kept)}
      picked={pr && `#${pr.number} ${pr.title}`}
      sources={owner !== HOME && !repo && <PrSource owner={owner} picked={pr} onPick={(picked) => show(scope === night ? own : scope, picked)} />}
      />
    </div>
  );
}
