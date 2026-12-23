// The session's changes, as the desktop's Review tab draws them (review/review-tab.tsx, brief.tsx, file-section.tsx,
// hunks.tsx, engine.tsx) [D1035, D1036]: the scope menu over the brief and a scope's files with their counts, one
// opened to its diff. Rust sends each side whole and where its hunks sit; the lines of a hunk are matched here.
// A line tapped takes a comment to the agent (Comments.tsx). Phone-only: one file shows at a time, its header taking
// it back to the list; no Open in or diff options.
// And a file a reply names or Files opens, read whole (FileSheet, FileBody), as the desktop's preview tab.
import { Skeleton, Spinning } from "../Loader";
import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { failure } from "../../../app/shared/session/run";
import { branchSince, couldntReadDiff, NO_TURN_WORDS, plural, REVIEW_SCOPES, REVIEW_WORDS } from "../../../app/shared/words";
import { briefFacts, captured, type Review as Shared, type ReviewScope } from "../../../app/shared/review";
import { Branch, ChevronLeft } from "../../../app/ui/src/icons";
import { FileIcon } from "../../../app/ui/src/icons/file-types";
import { forMac } from "../compose/state";
import { baseName, IMAGE_FILE } from "../../../app/shared/files";
import { CodeBlock } from "../thread/Code";
import { forgetImage, ThreadImage } from "../thread/Image";
import { color, mono, opacity, touch } from "../theme";
import { Diff } from "../prs/Diff";
import { haptic } from "../haptics";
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
  const [scope, setScope] = useState<Scope>(first ?? "last");
  const [review, setReview] = useState<Review | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  // The file it opens on, till a read has it or it is sought no further.
  const [target, setTarget] = useState(opened?.path ?? null);
  // Bumped once Update ran: the review and an opened file are read again, the checkout may have moved.
  const [reads, setReads] = useState(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  // Its comments, as Rust has them now.
  useEffect(() => chips.load(id), [id]);
  useEffect(() => {
    let live = true;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    setReview(null);
    setError(null);
    const load = () => {
      void run(["source", id, "review", scope]).then((reply) => {
        if (!live) return;
        if (reply.busy) {
          retryTimer = setTimeout(() => live && load(), 1000);
          return;
        }
        if (!reply.ok) return setError(failure(reply));
        setReview(reply.review);
        const found = target === null ? undefined : (reply.review as Review).files.find((each) => each.path === target);
        if (found) (setFile(found), setTarget(null));
        else if (target !== null && captured(scope)) setScope("uncommitted");
        else setTarget(null);
        // After Update, an opened file as the new read has it, or the list if it's gone from it.
        if (reads > 0) setFile((now) => now && ((reply.review as Review).files.find((each) => each.path === now.path) ?? null));
      });
    };
    load();
    return () => {
      live = false;
      clearTimeout(retryTimer);
    };
  }, [id, scope, reads]);
  const label = (value: Scope) => (value.startsWith("night:") ? "Overnight" : value === "branch" ? branchSince(review?.base ?? null) : REVIEW_SCOPES[value as keyof typeof REVIEW_SCOPES]);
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
      <Branches id={id} onChanged={() => setReads((n) => n + 1)} onCompare={() => (setPrSource(false), setFile(null), setScope("branch"))} />
      {prSource ? <>
        <Select label="Pull request" value={sourcePr?.ref ?? ""} options={[{ value: "", label: "Choose a pull request" }, ...prs.map((pr) => ({ value: pr.ref, label: `#${pr.number} ${pr.head} → ${pr.base}` }))]} onChange={(ref) => setSourcePr(prs.find((pr) => pr.ref === ref) ?? null)} />
        {sourcePr ? <PrFiles key={sourcePr.ref} id={id} target={sourcePr.ref} toAgent /> : <Text style={sheet.muted}>{prs.length ? "Choose a pull request to review its files." : "No open pull requests."}</Text>}
        {error ? <Text accessibilityRole="alert" style={sheet.error}>{error}</Text> : null}
      </> : <>
      <Update id={id} onAsked={onClose} onUpdated={() => setReads((n) => n + 1)} />
      <View style={st.tab}>
        {open ? (
          <Pressable accessibilityRole="button" onPress={() => (haptic.soft(), setFile(null))} style={({ pressed }) => [group.back, pressed && { opacity: opacity.dialogClose }]}>
            <ChevronLeft width={17} height={17} color={color.link} />
            <Text style={group.backText}>All files</Text>
          </Pressable>
        ) : (
          <Select label="Compare" value={scope} options={(scope.startsWith("night:") ? [scope, ...SCOPES] : SCOPES).map((value) => ({ value, label: label(value) }))} onChange={setScope} />
        )}
        {error ? <Text accessibilityRole="alert" style={st.error}>{error}</Text> : null}
        {open ? (
          <>
            {brief}
            <FileView key={reads} id={id} scope={scope} review={review} file={file} onBack={() => setFile(null)} />
          </>
        ) : !review ? (
          !error && <Skeleton rows={3} words="Reading changed files…" />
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
      <Card>
        <ListRow icon={icon(Branch)} title={prSource ? "Review this chat's changes" : "Review a pull request"} line={prSource ? undefined : "Open ones on this repository"} end={chevron} onPress={() => {
          setPrSource(!prSource);
          setSourcePr(null);
          if (!prSource) void run(["host", id, "search", "is:open"]).then((r) => {
            if (!mounted.current) return;
            if (r.ok) (setPrs(r.found[0]?.prs ?? []), setError(r.found[0]?.error ?? null));
            else setError(failure(r));
          });
        }} />
      </Card>
    </Sheet>
  );
}

/** "+3 −1", the desktop's Counts: mono, tabular, green and red, a zero dim. */
function Counts({ insertions, deletions }: { insertions: number; deletions: number }) {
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

function FileView({ id, scope, review, file, onBack }: { id: string; scope: Scope; review: Review; file: File; onBack: () => void }) {
  const { run } = forMac();
  const [contents, setContents] = useState<{ before: string; after: string; hunks: Hunk[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (file.binary) return;
    let live = true;
    setContents(null);
    setError(null);
    const where = captured(scope) ? [scope, review.turn?.before ?? "", review.turn?.after ?? ""] : [scope];
    void run(["source", id, "review-file", ...where, file.path, ...(file.from ? [file.from] : [])]).then((reply) => {
      if (!live) return;
      if (!reply.ok) return setError(failure(reply));
      // No contents (an odd answer) reads as a failed read, not "Loading…" for good.
      if (!Array.isArray(reply.contents?.hunks) || reply.contents.error) return setError(String(reply.contents?.error ?? "nothing came back"));
      setContents(reply.contents);
    });
    return () => void (live = false);
  }, [id, scope, review.turn?.before, review.turn?.after, file.path, file.from, file.binary]);
  return (
    <>
      <Card>
        <FileHeader file={file} open onPress={onBack} />
      </Card>
      {file.binary ? (
        <Text style={st.muted}>{REVIEW_WORDS.binaryFile}</Text>
      ) : error ? (
        <Text accessibilityRole="alert" style={[st.muted, st.error]}>{couldntReadDiff(error)}</Text>
      ) : !contents ? (
        <Spinning words={REVIEW_WORDS.loading} />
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
  return (
    <Sheet title={baseName(path)} description={path} onClose={onClose}>
      <FileBody id={id} path={path} line={line} shut={shut} />
    </Sheet>
  );
}

/** A checkout file read only as the Mac has it now: an image as its viewer shows it (`attach … view`, its copy in the
 * session's `viewed/`), any other its uncommitted side, whole, in the reply's code block. One `review-file` wouldn't
 * read as that same file (`shut`: a plain folder, a worker's edit folder) only says so. */
export function FileBody({ id, path, line, shut }: { id: string; path: string; line?: number; shut?: boolean }) {
  const { run } = forMac();
  const [got, setGot] = useState<{ code?: string; image?: string; error?: string } | null>(shut ? { error: `This file opens only on the computer.` } : null);
  useEffect(() => {
    if (shut) return;
    let live = true;
    setGot(null);
    const read = IMAGE_FILE.test(path)
      ? run(["attach", id, "view", path]).then((reply) => (reply.ok ? (forgetImage(id, reply.id), { image: String(reply.id) }) : { error: failure(reply) }))
      : run(["source", id, "file", path]).then((reply) => {
          if (!reply.ok) return { error: failure(reply) };
          if (!reply.file) return { error: "nothing came back" };
          if (reply.file.gone) return { error: "This file is no longer there." };
          if (reply.file.text === null || reply.file.text === undefined) return { error: REVIEW_WORDS.binaryFile };
          return { code: String(reply.file.text) };
        });
    void read.then((next) => live && setGot(next));
    return () => void (live = false);
  }, [id, path, shut]);
  const name = baseName(path);
  const raw = got?.code !== undefined ? got.code.replace(/\n$/, "") : undefined;
  const tooLarge = raw !== undefined && raw.length > 256 * 1024;
  return got?.image ? (
    <ThreadImage owner={id} attachment={got.image} label={path} style={st.image} whole />
  ) : raw !== undefined ? (
    <CodeBlock code={tooLarge ? `${raw.slice(0, 256 * 1024)}\n… (truncated at 256 KB)` : raw} language={tooLarge ? "" : name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : ""} keep={`file:${path}`} live={false} line={line} />
  ) : got ? (
    <Text accessibilityRole="alert" style={st.error}>{got.error}</Text>
  ) : (
    <Spinning words="Reading file…" />
  );
}

const st = StyleSheet.create({
  tab: { gap: 16 },
  error: { fontSize: 15, color: color.destructive },
  image: { width: "100%", aspectRatio: 4 / 3, borderRadius: 12 },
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
