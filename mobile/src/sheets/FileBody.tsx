// A checkout file read only as the Mac has it now, as the desktop's file tab shows it (files/viewer.tsx): a picture in its
// viewer, a CSV as a table or its text, Markdown as its preview or its source, any other text in the reply's code block,
// and for one with none (a document, a sound, an archive) what it is, with Open (iOS's QuickLook, which plays and
// previews) and Share. Its text is found in with a bar in its sheet's foot (`useFileFind`). Phone-only: a table shows
// its first rows alone, and an HTML file only its code.
import { type ContextType, type ReactNode, useCallback, useContext, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { ScrollView, Share, StyleSheet, Text, View } from "react-native";
import { baseName, FILE_WORDS, fileKind, formatBytes, IMAGE_FILE, TABLE_FILE } from "../../../app/shared/files";
import { lower, positions } from "../../../app/shared/find";
import { failure } from "../../../app/shared/session/run";
import { isNumeric, parseTable } from "../../../app/shared/table";
import { ChatCompose } from "../../../app/ui/src/icons";
import { Search } from "../../../app/ui/src/icons/tab";
import Link from "../../modules/link";
import { DialogButton, ToggleIconButton } from "../Button";
import { chipInto } from "../compose/state";
import { haptic } from "../haptics";
import { macNow } from "../link";
import { readView } from "../site/read";
import { Reveal, Segmented } from "../kit";
import { Spinning } from "../Loader";
import { CodeBlock } from "../thread/Code";
import { FindField, FindMarks } from "../thread/Find";
import { asFile, forgetImage, imageUri, ThreadImage } from "../thread/Image";
import { Markdown } from "../thread/Markdown";
import { useThreadSession } from "../thread/session-context";
import { color, fontWeight, radius, space } from "../theme";
import { BAR, SheetScroll } from "./Sheet";

/** How much text is shown, so a long log doesn't stall the sheet. */
const MOST = 256 << 10;
/** How many of a table's rows and columns are. */
const ROWS = 200;
const COLUMNS = 30;
/** Text only by its bytes. */
const DOCUMENT = /\.(pdf|rtf)$/i;
const MARKDOWN = /\.(md|markdown|mdx)$/i;
const VIEWS = [
  { value: "formatted", label: "Preview" },
  { value: "source", label: "Source" },
] as const;
const TABLE_VIEWS = [
  { value: "formatted", label: "Table" },
  { value: "source", label: "Text" },
] as const;
/** Matches counted at most, as the desktop's; past that, finding says so. */
const MAX_MATCHES = 10_000;
/** shortcut: marked this many each side of the current one, as each is a view of its own; all, once only lines in view are drawn. */
const MARKED = 250;

type Got = { code: string; size: number; cut: boolean } | { image: string } | { size: number | null } | { error: string; detail?: string };

/** What's found in a file: its words, the match gone to, and when it was (each time brings it into view). */
type Finding = { query: string; index: number; at: number };
/** A file's find: its state, for the FileBody it's given to, and its `bar`, for the foot of the sheet that holds it. */
export function useFileFind() {
  const [finding, setFinding] = useState<Finding | null>(null);
  const [count, setCount] = useState(0);
  // Held inside the matches: the file read again may have fewer.
  const current = Math.min(finding?.index ?? 0, Math.max(0, count - 1));
  const step = (by: 1 | -1) => finding && count > 0 && (haptic.select(), setFinding({ ...finding, index: (current + by + count) % count, at: Date.now() }));
  const close = () => setFinding(null);
  const bar = finding ? (
    <View style={st.find}>
      <FindField
        placeholder="Find"
        label="Find in file"
        previous="Previous match"
        next="Next match"
        count={!finding.query ? null : count === 0 ? "No results" : `${current + 1} of ${count >= MAX_MATCHES ? `${MAX_MATCHES}+` : count}`}
        none={count === 0}
        onChange={(query) => setFinding({ query, index: 0, at: Date.now() })}
        onStep={step}
        onDone={close}
      />
    </View>
  ) : undefined;
  return { finding, setCount, open: () => setFinding({ query: "", index: 0, at: 0 }), close, bar };
}
type FileFind = ReturnType<typeof useFileFind>;

/** `shut`: one `source` wouldn't read as that same file (a plain folder, a worker's edit folder), which only says so. `onClose` shuts its sheet once it's asked about. `pk`: the computer it's on, by default the one in front as it opens. `pull`: counts its sheet's pulls, each reading it again; `onRead`: it was read. */
export function FileBody({ id, pk: opened, path, line, shut, pull = 0, onRead, find, onClose }: { id: string; pk?: string; path: string; line?: number; shut?: boolean; pull?: number; onRead?: () => void; find?: FileFind; onClose: () => void }) {
  const [pk] = useState(() => opened ?? macNow());
  // A worker's files open over its lead's thread, which has no message of the worker's to ask in.
  const asks = useThreadSession().id === id;
  const [got, setGot] = useState<Got | null>(null);
  const [tries, setTries] = useState(0);
  const pulled = useRef(pull);
  useEffect(() => {
    if (shut) return;
    let live = true;
    // Pulled, its text stays till the new one is read; a picture is drawn again only from none.
    if (pulled.current === pull || IMAGE_FILE.test(path)) setGot(null);
    pulled.current = pull;
    const read: Promise<Got> = IMAGE_FILE.test(path)
      ? readView(["attach", id, "view", path], pk).then((reply) => (reply.ok ? (forgetImage(id, reply.id, "", pk), { image: String(reply.id) }) : { error: FILE_WORDS.failed, detail: failure(reply) }))
      : readView(["source", id, "file", path], pk).then((reply) => {
          if (!reply.ok || !reply.file) return { error: FILE_WORDS.failed, detail: reply.ok ? undefined : failure(reply) };
          const { gone, text, size, truncated } = reply.file;
          if (gone) return { error: FILE_WORDS.gone, detail: FILE_WORDS.goneDetail };
          return typeof text !== "string" || DOCUMENT.test(path) ? { size } : { code: text.slice(0, MOST), size, cut: truncated || text.length > MOST };
        });
    void read.catch((e) => ({ error: FILE_WORDS.failed, detail: String(e?.message ?? e) })).then((next) => live && (setGot(next), onRead?.()));
    return () => void (live = false);
  }, [id, path, shut, tries, pk, pull]); // eslint-disable-line react-hooks/exhaustive-deps
  if (shut) return <Text style={st.note}>This file opens only on the computer.</Text>;
  if (!got) return <Spinning words={FILE_WORDS.opening} />;
  if ("error" in got)
    return (
      <View style={st.body}>
        <View accessibilityRole="alert" style={st.about}>
          <Text style={st.title}>{got.error}</Text>
          {got.detail ? <Text style={st.note}>{got.detail}</Text> : null}
        </View>
        <DialogButton title={FILE_WORDS.again} variant="secondary" onPress={() => setTries(tries + 1)} />
      </View>
    );
  const ask = () => {
    chipInto.set({ id, chip: { kind: "mention", type: "file", id: path, label: path } });
    onClose();
  };
  return (
    <View style={st.body}>
      {"image" in got ? (
        <ThreadImage owner={id} attachment={got.image} label={path} style={st.image} whole />
      ) : !("code" in got) ? (
        <Whole id={id} pk={pk} path={path} size={got.size} />
      ) : got.code === "" ? (
        <Text style={st.note}>{FILE_WORDS.empty}</Text>
      ) : (
        <>
          <FileText code={got.code} path={path} cut={got.cut} keep={`file:${path}`} line={line} find={find} />
          {got.cut ? (
            <>
              <Text style={st.note}>{`This file is too large to show whole: here is the first ${formatBytes(got.code.length)} of ${formatBytes(got.size)}.`}</Text>
              <Whole id={id} pk={pk} path={path} />
            </>
          ) : null}
        </>
      )}
      {asks ? <DialogButton title={FILE_WORDS.ask} variant="secondary" Icon={ChatCompose} onPress={ask} /> : null}
    </View>
  );
}

/** A file's text in the reply's code block, or Markdown drawn or a CSV as a table, with a switch to its text; `find`: its sheet's, which finds in the text. */
export function FileText({ code: whole, path, cut, keep, line, find }: { code: string; path: string; cut: boolean; keep: string; line?: number; find?: FileFind }) {
  const [view, setView] = useState<"formatted" | "source">(line ? "source" : "formatted");
  const name = baseName(path);
  const views = whole.trim() === "" ? null : MARKDOWN.test(path) ? VIEWS : TABLE_FILE.test(path) ? TABLE_VIEWS : null;
  const formatted = views !== null && view === "formatted";
  const code = whole.replace(/\n$/, "");
  // Typing goes on while a long file is marked again.
  const finding = useDeferredValue(find?.finding ?? null);
  const needle = lower(finding?.query ?? "");
  const found = useMemo(() => positions(lower(code), needle).slice(0, MAX_MATCHES), [code, needle]);
  const current = Math.min(finding?.index ?? 0, Math.max(0, found.length - 1));
  const hits = useMemo(() => {
    const first = Math.max(0, current - MARKED);
    return found.slice(first, current + MARKED + 1).map((from, index) => ({ from, to: from + needle.length, current: first + index === current }));
  }, [found, current, needle]);
  useEffect(() => find?.setCount(found.length), [found.length]);
  const at = finding?.at ?? 0;
  const marks = useMemo(() => (needle ? { needle, items: NO_ITEMS, back: -1, at, opens: true, tint: color.findCurrent } : null), [needle, at]);
  return (
    <>
      {views || find ? (
        <View style={st.top}>
          <View style={st.views}>{views ? <Segmented label="View" value={view} options={views} onChange={(next) => (setView(next), next === "formatted" && find?.close())} /> : null}</View>
          {find ? (
            // It finds in the text, so that shows, as the desktop's.
            <ToggleIconButton label="Find in file" on={find.finding !== null} size="bar" onPress={() => (find.finding ? find.close() : (setView("source"), find.open()))}>
              <Search width={17} height={17} color={color.mutedForeground} />
            </ToggleIconButton>
          ) : null}
        </View>
      ) : null}
      {!formatted ? (
        <FindMarks.Provider value={marks}>
          <Revealing>
            <CodeBlock code={code} language={cut || !name.includes(".") ? "" : name.slice(name.lastIndexOf(".") + 1)} keep={keep} live={false} line={line} hits={hits} />
          </Revealing>
        </FindMarks.Provider>
      ) : views === VIEWS ? (
        <View><Markdown text={code} keep={keep} /></View>
      ) : (
        <Table text={whole} path={path} cut={cut} />
      )}
    </>
  );
}
const NO_ITEMS: ReadonlySet<string> = new Set();

/** The sheet's own `Reveal`: the match gone to comes a third of the way down, clear of the keyboard, unless it's in sight. */
function Revealing({ children }: { children: ReactNode }) {
  const scroll = useContext(SheetScroll);
  const reveal = useCallback<NonNullable<ContextType<typeof Reveal>>>((field) => {
    const view = scroll?.current;
    view?.measureInWindow((_x, top, _w, tall) => view.getInnerViewRef()?.measureInWindow((_ix, start) => field.measureInWindow((_fx, y) => {
      if (y < top + BAR || y > top + tall / 2) view.scrollTo({ y: Math.max(0, y - start - tall / 3), animated: true });
    })));
  }, [scroll]);
  return <Reveal value={reveal}>{children}</Reveal>;
}

/** The whole file, brought over once it's asked for: opened by iOS or shared. `size`: with what it is, for one that shows nothing else. */
function Whole({ id, pk, path, size }: { id: string; pk: string; path: string; size?: number | null }) {
  const [busy, setBusy] = useState<"open" | "share" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const bring = async (what: "open" | "share") => {
    setBusy(what);
    setError(null);
    try {
      const reply = await readView(["attach", id, "view", path], pk);
      if (!reply.ok) return setError(failure(reply));
      // The same id for each reading of it, so an older copy goes first.
      forgetImage(id, reply.id, "", pk);
      const uri = await imageUri(id, reply.id, "application/octet-stream", "", pk);
      if (pk !== macNow()) return;
      if (!uri) return setError("Couldn't read this file from your computer.");
      await asFile(uri, (file) => (what === "open" ? Link.preview!(file.uri) : Share.share({ url: file.uri })), baseName(path));
    } catch {
      setError(FILE_WORDS.failed);
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      {size !== undefined ? (
        <View style={st.about}>
          <Text style={st.title}>{baseName(path)}</Text>
          <Text style={st.note}>{[fileKind(path), size !== null && formatBytes(size)].filter(Boolean).join(" · ")}</Text>
        </View>
      ) : null}
      {busy ? <Text style={st.note}>Loading this file from your computer…</Text> : null}
      {error ? <Text accessibilityRole="alert" style={st.error}>{error}</Text> : null}
      {Link.preview ? <DialogButton title={size === undefined ? "Open the whole file" : "Open"} busy={busy === "open"} disabled={busy !== null} onPress={() => void bring("open")} /> : null}
      <DialogButton title="Share…" variant="secondary" busy={busy === "share"} disabled={busy !== null} onPress={() => void bring("share")} />
    </>
  );
}

/** Drawn a column at a time, so each is as wide as its widest cell. */
function Table({ text, path, cut }: { text: string; path: string; cut: boolean }) {
  const { head, rows, all } = useMemo(() => {
    const [head = [], ...rows] = parseTable(text, path);
    // A cut file's last row is likely half of one.
    if (cut && rows.length > 1) rows.pop();
    return { head, rows: rows.slice(0, ROWS), all: rows.length };
  }, [text, path, cut]);
  return (
    <>
      <ScrollView horizontal style={st.table} contentContainerStyle={st.wide}>
        {head.slice(0, COLUMNS).map((title, at, shown) => {
          const end = isNumeric(rows.map((row) => row[at] ?? "")) && st.end;
          return (
            <View key={at} style={at === shown.length - 1 && st.last}>
              <View style={st.head}><Text style={[st.cell, st.strong, end]} numberOfLines={1}>{title || " "}</Text></View>
              {rows.map((row, r) => <View key={r} style={r > 0 && st.rule}><Text style={[st.cell, end]} numberOfLines={1}>{row[at] || " "}</Text></View>)}
            </View>
          );
        })}
      </ScrollView>
      {all > ROWS || head.length > COLUMNS ? (
        <Text style={st.note}>{`Showing ${all > ROWS ? `the first ${ROWS} rows` : "every row"}${head.length > COLUMNS ? ` and the first ${COLUMNS} columns` : ""}.`}</Text>
      ) : null}
    </>
  );
}

const st = StyleSheet.create({
  body: { gap: space(4) },
  top: { flexDirection: "row", alignItems: "center", gap: space(2) },
  views: { flex: 1 },
  find: { flexDirection: "row", alignItems: "center", gap: space(2) },
  about: { gap: space(1), alignItems: "center", paddingVertical: space(4) },
  title: { fontSize: 17, fontWeight: fontWeight.semibold, color: color.foreground, textAlign: "center" },
  note: { fontSize: 13, color: color.mutedForeground, textAlign: "center" },
  error: { fontSize: 15, color: color.destructive },
  image: { width: "100%", aspectRatio: 4 / 3, borderRadius: radius.thread },
  table: { borderWidth: 1, borderColor: color.border, borderRadius: radius.thread },
  wide: { minWidth: "100%" },
  // The rest of the box is its, so each row's line runs the whole way.
  last: { flexGrow: 1 },
  cell: { fontSize: 15, lineHeight: 20, maxWidth: space(72), paddingHorizontal: space(3), paddingVertical: space(2), color: color.chatForeground },
  strong: { fontWeight: fontWeight.semibold },
  head: { borderBottomWidth: 1, borderBottomColor: color.border },
  rule: { borderTopWidth: 1, borderTopColor: color.tableRule },
  end: { alignSelf: "flex-end", textAlign: "right", fontVariant: ["tabular-nums"] },
});
