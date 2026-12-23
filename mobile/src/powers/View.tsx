// Images and files a reply names by their path on the Mac (`attach <id> view`, crates/daemon/src/remote/rows.rs): one in the session's
// checkout comes as asked; any other only as its own resolved path, signed with no prompt (power `paths`, D57). The
// Mac's copy then comes through `attachment`: a reply's own image (`![…](path)`) drawn in place, as the desktop's
// ReplyImage; a tapped path opened whole, as the desktop's viewer [D140]. What each came to is kept apart from the reply,
// so a reply folded away or scrolled off mid-signature loses neither.
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { signed } from "../act/act";
import { forMac } from "../compose/state";
import { macNow } from "../link";
import { thread } from "../mac/mac";
import { forgetImage, ThreadImage, Viewer } from "../thread/Image";
import { AttachmentSheet } from "../thread/Attachment";
import { PictureGrid } from "../thread/PictureGrid";
import { ViewImage } from "../thread/view-image";
import { color, radius } from "../theme";
import { refusal } from "./powers";
import { absolute, IMAGE_FILE } from "../../../app/shared/files";
import { pathOf } from "../../../app/shared/markdown";
import type { Named } from "../../../app/shared/picture-rows";
import { store } from "../../../app/shared/store";

// Every ask's number, unique in the app.
let asks = 0;

/** A path asked (`n`, its ask): being read, to sign, shown (the Mac's copy's id), or refused in the Mac's words (at `failed`); `inline`, the reply's own image, asked while it was `early` (still written). */
type Viewed = { path: string; n: number; sign?: string; id?: string; mime?: string; error?: string; failed?: number; inline?: boolean; early?: boolean };
/** A reply's image that couldn't be read is read again once this old, when its row is drawn again, as the desktop's. */
const AGAIN_MS = 10_000;
const NONE: readonly Viewed[] = [];
/** Each reply's taps, by Mac, session and reply. */
const viewed = store<ReadonlyMap<string, readonly Viewed[]>>(new Map());

/** The reply's own images: where its Markdown draws them, and whether it is still being written. */
export const Inline = createContext<{ at: string; streaming: boolean; show: (path: string) => void } | null>(null);

/** The reply's text with its images drawn and paths to tap, a tap's wait or refusal under it; `keep`, the reply's id. */
export function ReplyImages({ keep, streaming = false, children }: { keep: string; streaming?: boolean; children: ReactNode }) {
  const { run } = forMac();
  const owner = useSyncExternalStore(thread.subscribe, () => thread.get()?.id);
  const at = `${macNow()}\n${owner}\n${keep}`;
  const shown = useSyncExternalStore(viewed.subscribe, () => viewed.get().get(at) ?? NONE);
  const runRef = useRef(run);
  runRef.current = run;
  const ctxRef = useRef({ owner, at, streaming });
  ctxRef.current = { owner, at, streaming };
  const setShown = useCallback(
    (key: string, change: (now: readonly Viewed[]) => readonly Viewed[]) =>
      viewed.set(new Map(viewed.get()).set(key, change(viewed.get().get(key) ?? NONE))),
    [],
  );
  const ask = useCallback(
    (path: string, inline: boolean) => {
      const { owner: who, at: key, streaming: live } = ctxRef.current;
      if (!who) return;
      const set = (n: number, next: Omit<Viewed, "path" | "n">) => setShown(key, (now) => now.map((each) => (each.n === n ? { ...each, ...next } : each)));
      const answered = (n: number, sent: string, again: boolean) => (reply: Record<string, any>) => {
        const was = (viewed.get().get(key) ?? NONE).find((each) => each.n === n);
        if (!was) return;
        if (reply.ok) {
          forgetImage(who, reply.id);
          return set(n, { id: reply.id, mime: reply.mime });
        }
        const sign = reply.error === "not_canonical" && typeof reply.path === "string" ? reply.path : !again && reply.error === "Needs Face ID" && absolute(sent) ? sent : null;
        if (sign === null) return set(n, { error: refusal(reply), failed: Date.now() });
        set(n, { sign });
        void signed(["attach", who, "view", sign]).then(answered(n, sign, true));
      };
      const n = ++asks;
      setShown(key, (now) => [...now.filter((each) => each.path !== path || each.inline !== inline), { path, n, inline, early: inline && live }]);
      void runRef.current(["attach", who, "view", path]).then(answered(n, path, false));
    },
    [setShown],
  );
  const view = useCallback((path: string) => ask(path, false), [ask]);
  const show = useCallback(
    (path: string) => {
      const { owner: who, at: key, streaming: live } = ctxRef.current;
      const had = (viewed.get().get(key) ?? NONE).find((each) => each.path === path && each.inline);
      if (who && (!had || (had.error && ((had.early && !live) || Date.now() - had.failed! > AGAIN_MS)))) ask(path, true);
    },
    [ask],
  );
  const inlineValue = useMemo(() => (owner ? { at, streaming, show } : null), [owner, at, streaming, show]);
  // A tap opens it whole as it comes, as the desktop's viewer opens on the click; nothing stays under the reply.
  const whole = shown.find((each) => !each.inline && each.id);
  const close = (each: Viewed) => () => setShown(at, (now) => now.filter((one) => one.n !== each.n));
  return (
    <ViewImage.Provider value={owner ? view : null}>
      <Inline.Provider value={inlineValue}>{children}</Inline.Provider>
      {whole && owner ? (
        // Any other file read only in its sheet, a PDF in QuickLook, as the desktop's tab shows it [D146].
        (whole.mime ? whole.mime.startsWith("image/") : IMAGE_FILE.test(whole.path)) ? (
          <Viewer images={[{ attachment: whole.id!, label: whole.path, owner }]} index={0} onClose={close(whole)} />
        ) : (
          <AttachmentSheet owner={owner} file={{ id: whole.id!, name: whole.path, mime: whole.mime ?? "application/octet-stream" }} onClose={close(whole)} />
        )
      ) : null}
      {shown.filter((each) => !each.inline && !each.id).map((each) => (
        <View key={each.path} style={st.viewed}>
          {each.error ? (
            <Text style={st.error}>{each.error}</Text>
          ) : (
            <ActivityIndicator color={color.mutedForeground} style={{ alignSelf: "flex-start" }} />
          )}
          <Text style={st.name} numberOfLines={1}>{each.path.split("/").pop()}</Text>
        </View>
      ))}
    </ViewImage.Provider>
  );
}

/** A reply's own image (`![alt](path)`, its paragraph's only part), in place as the desktop's ReplyImage: at its own shape once read, its name and the Mac's words if it can't be. */
export function InlineImage({ src, alt, fallback }: { src: string; alt: string; /** Outside a reply (a bubble, a PR's text): as it was. */ fallback: ReactNode }) {
  const inline = useContext(Inline);
  const path = pathOf(src);
  const owner = useSyncExternalStore(thread.subscribe, () => thread.get()?.id);
  const each = useSyncExternalStore(viewed.subscribe, () => (inline ? viewed.get().get(inline.at)?.find((one) => one.path === path && one.inline) : undefined));
  // Again when its read fails, so one that ended while it was read still gets its one more read.
  useEffect(() => inline?.show(path), [inline?.at, inline?.streaming, path, each?.failed]);
  if (!inline) return fallback;
  if (each?.id) return <ThreadImage owner={owner} attachment={each.id} label={alt || path} style={st.image} whole fit />;
  return (
    <View style={st.viewed}>
      {each?.error ? <Text style={st.error}>{each.error}</Text> : <ActivityIndicator color={color.mutedForeground} style={{ alignSelf: "flex-start" }} />}
      <Text style={st.name} numberOfLines={1}>{alt || path.split("/").pop()}</Text>
    </View>
  );
}

/** A reply's own images that follow each other, as the grid: each its square from the start, one that can't be read its name and the Mac's words in it. */
export function InlineImages({ pictures }: { pictures: readonly Named[] }) {
  const inline = useContext(Inline);
  const owner = useSyncExternalStore(thread.subscribe, () => thread.get()?.id);
  const seen = useSyncExternalStore(viewed.subscribe, () => (inline && viewed.get().get(inline.at)) || NONE);
  const each = pictures.map(({ src }) => seen.find((one) => one.inline && one.path === pathOf(src)));
  // Again when a read fails, as InlineImage's.
  useEffect(() => pictures.forEach(({ src }) => inline?.show(pathOf(src))), [inline?.at, inline?.streaming, pictures.map(({ src }) => src).join("\n"), each.map((one) => one?.failed).join()]);
  const nameOf = (at: number) => pictures[at]!.alt || pathOf(pictures[at]!.src).split("/").pop()!;
  return (
    <PictureGrid
      pictures={each.map((one, at) => (one?.id ? { owner, attachment: one.id, label: nameOf(at) } : null))}
      other={(at) =>
        each[at]?.error ? (
          <>
            <Text style={st.name} numberOfLines={2}>{nameOf(at)}</Text>
            <Text style={[st.name, { color: color.destructive }]} numberOfLines={3}>{each[at]!.error}</Text>
          </>
        ) : (
          <ActivityIndicator accessibilityLabel={nameOf(at)} color={color.mutedForeground} />
        )
      }
    />
  );
}

const st = StyleSheet.create({
  viewed: { gap: 4 },
  image: { width: "100%", aspectRatio: 4 / 3, borderRadius: radius.image },
  name: { fontSize: 13, color: color.mutedForeground },
  error: { fontSize: 15, color: color.destructive },
});
