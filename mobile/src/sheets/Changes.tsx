// The session's changes, as the desktop's Review tab draws them (review/review-tab.tsx, brief.tsx, file-section.tsx,
// hunks.tsx, engine.tsx) [D1035, D1036]: the scope menu over the brief and a scope's files with their counts, one
// opened to its diff. Rust sends each side whole and where its hunks sit; the lines of a hunk are matched here.
// A line tapped takes a comment to the agent (Comments.tsx). Phone-only: one file shows at a time, its header taking
// it back to the list; no Open in or diff options.
// And a file a reply names, read whole (FileSheet), as the desktop's preview tab.
import { Skeleton, Spinning } from "../Loader";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { failure } from "../../../app/shared/session/run";
import { branchSince, couldntReadDiff, NO_TURN_WORDS, plural, REVIEW_SCOPES, REVIEW_WORDS } from "../../../app/shared/words";
import { askedScope, briefFacts, captured, type Review as Shared, type ReviewScope } from "../../../app/shared/review";
import { Branch, ChevronLeft } from "../../../app/ui/src/icons";
import { FileIcon } from "../../../app/ui/src/icons/file-types";
import { DialogButton } from "../Button";
import { forMac } from "../compose/state";
import { lists } from "../mac/mac";
import { ErrorState } from "../thread/rows/parts";
import { Repos, useRepos } from "./Repos";
import { baseName } from "../../../app/shared/files";
import { color, mono, opacity, touch } from "../theme";
import { Diff } from "../prs/Diff";
import { haptic } from "../haptics";
import { FileBody, useFileFind } from "./FileBody";
import { Card, chevron, group, icon, ListRow } from "./group";
import { Sheet, st as sheet } from "./Sheet";
import { Update } from "./Update";
import { Branches } from "../prs/Branches";
import { PrFiles } from "../prs/Files";
import type { PrRow } from "../../../app/shared/pull-requests";
import { Select } from "../kit";

/** What Changes compares, as the desktop's Review: a night's only when its morning opens it. */
export type Scope = ReviewScope;
export type File = { path: string; from: string | null; status: string; insertions: number; deletions: number; binary?: boolean };
type Review = Omit<Shared, "files"> & { files: (File & Partial<Shared["files"][number]>)[] };
type Hunk = { id: string; header: string };

const SCOPES: Scope[] = ["last", "uncommitted", "staged", "unstaged", "branch"];

/**
 * `file`: the file to open on, as the desktop's Review tab opens on one: in Last turn (or `scope`), else once in
 * Uncommitted, where older turns' changes are, else the list. `scope`: a night, from its morning.
 */
export function Changes({ id, file: opened, scope: first, onClose }: { id: string; file?: File; scope?: Scope; onClose: () => void }) {
  const { run, chips } = forMac();
  const [sourcePr, setSourcePr] = useState<PrRow | null>(null);
  const [prs, setPrs] = useState<PrRow[]>([]);
  const [prSource, setPrSource] = useState(false);
  const [prError, setPrError] = useState<string | null>(null);
  const [scope, setScope] = useState<Scope>(first ?? "last");
  const [review, setReview] = useState<Review | null>(null);
  // No git in its folder: the review's own line says so, with no branch, base or pull request rows. Kept as scopes change.
  const [plain, setPlain] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  // The file it opens on, till a read has it or it is sought no further.
  const [target, setTarget] = useState(opened?.path ?? null);
  // Bumped to read it all again: Refresh, Try again, and once Update ran, the checkout may have moved.
  const [reads, setReads] = useState(0);
  const again = () => setReads((n) => n + 1);
  const [loading, setLoading] = useState(false);
  const ready = useSyncExternalStore(lists.subscribe, () => lists.get().ready);
  // A turn's start and end change what it compares, as the desktop's Review.
  const turned = useSyncExternalStore(lists.subscribe, () => {
    const row = lists.get().rows.find((each) => each.id === id);
    return row ? `${row.sent} ${row.finished}` : "";
  });
  // A folder chat's review is one claimed repo's [D494]; a night's is all of them.
  const [repo, setRepo] = useState<string | null>(null);
  const repos = useRepos(id, scope.startsWith("night:") ? null : `${reads} ${ready} ${turned}`);
  const picking = Boolean(repos.folder) && !repo && !prSource;
  const at = repo ? `${id}@${repo}` : id;
  /** Another scope's or repo's diff isn't shown under this one's loading or error. */
  const show = (next: Scope) => (setScope(next), setReview(null), setError(null), setFile(null));
  const pickRepo = (name: string | null) => (setRepo(name), setTarget(null), show("branch"));
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  // Its comments, as Rust has them now.
  useEffect(() => chips.load(id), [id]);
  // What's drawn stays while it is read again, and when that fails.
  useEffect(() => {
    if (picking) return;
    let live = true;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    setLoading(true);
    const load = () => {
      void run(["source", at, "review", scope]).then((reply) => {
        if (!live) return;
        if (reply.busy) {
          retryTimer = setTimeout(() => live && load(), 1000);
          return;
        }
        setLoading(false);
        if (!reply.ok) return setError(failure(reply));
        setError(null);
        setReview(reply.review);
        setPlain(Boolean(reply.review.plain));
        const found = target === null ? undefined : (reply.review as Review).files.find((each) => each.path === target);
        if (found) (setFile(found), setTarget(null));
        else if (target !== null && captured(scope)) show("uncommitted");
        else setTarget(null);
        // An opened file as the new read has it, or the list if it's gone from it.
        setFile((now) => now && ((reply.review as Review).files.find((each) => each.path === now.path) ?? null));
      });
    };
    load();
    return () => {
      live = false;
      clearTimeout(retryTimer);
    };
  }, [at, scope, reads, ready, turned, picking]);
  const findPrs = () => void run(["host", id, "search", "is:open"]).then((r) => {
    if (!mounted.current) return;
    if (r.ok) (setPrs(r.found[0]?.prs ?? []), setPrError(r.found[0]?.error ?? null));
    else setPrError(failure(r));
  });
  const label = (value: Scope) => (askedScope(value) ?? (value === "branch" ? branchSince(review?.base ?? null) : REVIEW_SCOPES[value as keyof typeof REVIEW_SCOPES]));
  const open = file && review;
  const brief = review && !review.none && (
    <View style={st.facts}>
      <View style={st.brief}>
        <Text style={st.briefText}>{plural(review.files.length, "file")} changed</Text>
        <Text style={st.briefText}><Counts {...review} /></Text>
      </View>
      {briefFacts(review as Shared).map((fact, at) => <Text key={at} style={[st.briefText, fact.tone === "warn" && { color: color.warning }]}>{fact.text.replaceAll("`", "")}</Text>)}
    </View>
  );
  return (
    // One sheet throughout, its file's diff in place of the list: a sheet can't give way to another as it goes.
    <Sheet title="Changes" onClose={onClose}>
      {repos.folder || plain ? null : <Branches id={id} onChanged={again} onCompare={() => (setPrSource(false), show("branch"))} />}
      {prSource ? <>
        <Select label="Pull request" value={sourcePr?.ref ?? ""} options={[{ value: "", label: "Choose a pull request" }, ...prs.map((pr) => ({ value: pr.ref, label: `#${pr.number} ${pr.head} → ${pr.base}` }))]} onChange={(ref) => setSourcePr(prs.find((pr) => pr.ref === ref) ?? null)} />
        {sourcePr ? <PrFiles key={sourcePr.ref} id={id} target={sourcePr.ref} toAgent /> : <Text style={sheet.muted}>{prs.length ? "Choose a pull request to review its files." : "No open pull requests."}</Text>}
        {prError ? <ErrorState summary={prError} onRetry={findPrs} /> : null}
      </> : picking ? <Repos {...repos} onPick={pickRepo} onRetry={again} /> : <>
      {repos.folder ? <Back title="All repos" onPress={() => pickRepo(null)} /> : plain ? null : <Update id={id} onAsked={onClose} onUpdated={again} />}
      {repo ? <Text style={group.heading}>{repo}</Text> : null}
      <View style={st.tab}>
        <View style={st.top}>
        {open ? (
          <Back title="All files" onPress={() => setFile(null)} />
        ) : (
          <Select label="Compare" value={scope} options={(askedScope(scope) ? [scope, ...SCOPES] : repo ? SCOPES.filter((each) => each !== "last") : SCOPES).map((value) => ({ value, label: label(value) }))} onChange={show} />
        )}
          <View style={st.fill} />
          {!ready ? <Text style={group.detail}>Reconnecting…</Text> : loading && review ? <Spinning size="small" /> : <DialogButton title="Refresh" variant="link-blue" size="sm" disabled={loading} onPress={again} />}
        </View>
        {error && ready ? <ErrorState summary={error} onRetry={again} /> : null}
        {open ? (
          <>
            {brief}
            <FileView key={`${at} ${scope} ${file.path}`} id={id} at={at} scope={scope} review={review} file={file} onBack={() => setFile(null)} />
          </>
        ) : !review ? (
          !(error && ready) && <Skeleton rows={3} words="Reading changed files…" />
        ) : review.none ? (
          <Text accessibilityRole="summary" style={group.empty}>{NO_TURN_WORDS[review.none as keyof typeof NO_TURN_WORDS] ?? review.none}</Text>
        ) : (
          <>
            {brief}
            {review.files.length === 0 ? <Text style={group.empty}>{REVIEW_WORDS.noChanges}</Text> : <Card>{review.files.map((each) => <FileHeader key={each.path} file={each} open={false} onPress={() => setFile(each)} />)}</Card>}
          </>
        )}
      </View>
      </>}
      {plain && !prSource ? null : <Card>
        <ListRow icon={icon(Branch)} title={prSource ? "Review this chat's changes" : "Review a pull request"} line={prSource ? undefined : "Open ones on this repository"} end={chevron} onPress={() => {
          setPrSource(!prSource);
          setSourcePr(null);
          setPrError(null);
          if (!prSource) findPrs();
        }} />
      </Card>}
    </Sheet>
  );
}

const Back = ({ title, onPress }: { title: string; onPress: () => void }) => (
  <Pressable accessibilityRole="button" onPress={() => (haptic.soft(), onPress())} style={({ pressed }) => [group.back, pressed && { opacity: opacity.dialogClose }]}>
    <ChevronLeft width={17} height={17} color={color.link} />
    <Text style={group.backText}>{title}</Text>
  </Pressable>
);

/** "+3 −1", the desktop's Counts: mono, tabular, green and red, a zero dim. */
export function Counts({ insertions, deletions }: { insertions: number; deletions: number }) {
  return (
    <Text style={st.counts}>
      <Text style={{ color: insertions === 0 ? color.mutedForeground : color.success }}>+{insertions}</Text>{" "}
      <Text style={{ color: deletions === 0 ? color.mutedForeground : color.destructive }}>−{deletions}</Text>
    </Text>
  );
}

/** A file's header, as FileSection's: its icon, its name over its folder, its counts; the click opens or folds its diff. A row of iOS's list. */
function FileHeader({ file, open, onPress }: { file: File; open: boolean; onPress: () => void }) {
  const folder = file.path.includes("/") ? file.path.slice(0, file.path.lastIndexOf("/")) : "";
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => (haptic.soft(), onPress())} style={({ pressed }) => [st.file, pressed && { backgroundColor: color.fill }]}>
      <FileIcon name={file.path} />
      <View style={st.words}>
        <Text style={st.path} numberOfLines={1}>{file.from ? `${baseName(file.from)} → ${baseName(file.path)}` : baseName(file.path)}</Text>
        {folder ? <Text style={st.folder} numberOfLines={1} ellipsizeMode="head">{folder}</Text> : null}
      </View>
      <Text style={group.detail}>{file.binary ? REVIEW_WORDS.binary : <Counts {...file} />}</Text>
      {open ? null : chevron}
    </Pressable>
  );
}

/** Read again with the review it's in; what's drawn stays meanwhile, and when that fails. */
function FileView({ id, at, scope, review, file, onBack }: { id: string; at: string; scope: Scope; review: Review; file: File; onBack: () => void }) {
  const { run } = forMac();
  const [contents, setContents] = useState<{ before: string; after: string; hunks: Hunk[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (file.binary) return;
    let live = true;
    const where = captured(scope) ? [scope, review.turn?.before ?? "", review.turn?.after ?? ""] : [scope];
    void run(["source", at, "review-file", ...where, file.path, ...(file.from ? [file.from] : [])]).then((reply) => {
      if (!live) return;
      if (!reply.ok) return setError(failure(reply));
      // No contents (an odd answer) reads as a failed read, not "Loading…" for good.
      if (!Array.isArray(reply.contents?.hunks) || reply.contents.error) return setError(String(reply.contents?.error ?? "nothing came back"));
      setError(null);
      setContents(reply.contents);
    });
    return () => void (live = false);
  }, [at, scope, review, file.path, file.from, file.binary, tries]);
  return (
    <>
      <Card>
        <FileHeader file={file} open onPress={onBack} />
      </Card>
      {error && !file.binary ? <ErrorState summary={couldntReadDiff(error)} onRetry={() => (setError(null), setTries((n) => n + 1))} /> : null}
      {file.binary ? (
        <Text style={st.muted}>{REVIEW_WORDS.binaryFile}</Text>
      ) : !contents ? (
        !error && <Spinning words={REVIEW_WORDS.loading} />
      ) : contents.hunks.length === 0 ? (
        <Text style={st.muted}>{REVIEW_WORDS.noContentChanges}</Text>
      ) : (
        <Diff id={id} path={file.path} {...contents} />
      )}
    </>
  );
}

/** A file an answer names, read whole (FileBody) in a sheet of its own, at `line` where the answer names one. */
export function FileSheet({ id, path, line, shut, onClose }: { id: string; path: string; line?: number; shut?: boolean; onClose: () => void }) {
  const find = useFileFind();
  return (
    <Sheet title={baseName(path)} description={path} pin footer={find.bar} onClose={onClose}>
      <FileBody id={id} path={path} line={line} shut={shut} find={find} onClose={onClose} />
    </Sheet>
  );
}

const st = StyleSheet.create({
  tab: { gap: 16 },
  top: { flexDirection: "row", alignItems: "center", gap: 8 },
  fill: { flex: 1 },
  // Its size from where it sits: the brief's 13, a row's 15.
  counts: { fontFamily: mono, fontVariant: ["tabular-nums"], flexShrink: 0 },
  file: { flexDirection: "row", alignItems: "center", minHeight: touch, gap: 12, paddingHorizontal: 16, paddingVertical: 10 },
  words: { flex: 1, minWidth: 0, gap: 2 },
  path: { fontSize: 17, color: color.foreground },
  folder: { fontSize: 13, color: color.mutedForeground },
  facts: { gap: 4, paddingHorizontal: 4, marginBottom: -8 },
  brief: { flexDirection: "row", justifyContent: "space-between", gap: 12 },
  briefText: { fontSize: 13, color: color.quietForeground },
  muted: { fontSize: 15, color: color.mutedForeground },
});
