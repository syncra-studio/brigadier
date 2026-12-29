// A mockup design's live page, as the desktop's mockup/frame.tsx: its file comes from the computer once and stays on
// the phone, shown sealed by modules/drawing. Its picture is there till the page is, and when it won't start.
import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { DESIGN_CSP, withHelper } from "../../../app/shared/design-helper";
import { File } from "expo-file-system";
import type { BoardDesign, BoardFrame, BoardScreen } from "../../../app/shared/mockup";
import { type Camera, type DrawingHandle, DrawingView } from "../../modules/drawing";
import { openLink } from "../browser/links";
import { macNow } from "../link";
import { color, radius, shadow, space, text } from "../theme";
import { act, hear, type Page, stateOf, useConnected, widthOf } from "./design";
import { imageUri, type Picture, ThreadImage } from "./Image";
import { useThreadSession } from "./session-context";

/** A `shot`, `/attachment/<owner>/<id>?v=<ms>`, as the thread's pictures load one. */
export function pictureOf(f: Pick<BoardFrame, "shot" | "name">): Picture | null {
  const m = f.shot ? /\/attachment\/([^/]+)\/([^?]+)(?:\?v=(\d+))?/.exec(f.shot) : null;
  return m ? { owner: m[1], attachment: m[2]!, rev: m[3] ?? "", label: f.name } : null;
}

/** Laid out at its own width, `wide`, however large its place shows it: on the canvas, or played. A desktop one played zooms in (modules/drawing). */
const head = (wide: number, phone: boolean) => `<!doctype html><meta http-equiv="Content-Security-Policy" content="${DESIGN_CSP}"><meta charset="utf-8"><meta name="viewport" content="width=${wide},${phone ? "user-scalable=no,shrink-to-fit=no" : "maximum-scale=4"}"><style>html{-webkit-text-size-adjust:100%}</style>`;

/** A live page's address: whose it is, and which. A board from before those has only pictures. */
const LIVE = /^mockup:\/\/([^/]+)\/p(\d+)\/page/;

/** A design's page, from the phone's own copy or brought over; null till then, and for a board from before live designs. */
function useHtml(url: string, mac: string, wide: number, phone: boolean) {
  const connected = useConnected();
  const [html, setHtml] = useState<string | null>();
  useEffect(() => {
    const [, owner, n] = LIVE.exec(url) ?? [];
    if (!owner || html) return;
    setHtml(undefined);
    let live = true;
    void imageUri(owner, `board/pages/${n}.html`, "text/html", "", mac)
      .then((uri) => (uri ? new File(uri).text() : null))
      // A page's own viewport would win over ours.
      .then((page) => live && setHtml(page ? head(wide, phone) + withHelper(page.replace(/<meta[^>]*\bviewport\b[^>]*>/gi, ""), color.mockupPin) : null))
      .catch(() => live && setHtml(null));
    return () => void (live = false);
  }, [url, mac, connected]);
  return html;
}

type Props = {
  design: BoardDesign;
  /** `designKey`. */
  id: string;
  screen: BoardScreen;
  /** Not one that waits out of sight, or behind the one played. */
  shown: boolean;
  /** Gets it, for `under`. */
  page?: RefObject<Page | null>;
  /** On the canvas: what's to be said over it, as its own size there can't be read. */
  onNotice?: (notice: Notice | null) => void;
  /** Played: it has the whole screen and scrolls in itself, and tells when it's pulled down from its top. */
  onPull?: () => void;
  /** Played: its page has painted as the one shown, or there's only its picture. */
  onPainted?: () => void;
  /** Played: a tap is a comment's, in the page's pixels. */
  commenting?: boolean;
  onSpot?: (spot: { x: number; y: number }) => void;
  onView?: (view: Camera & { w: number; h: number }) => void;
  /** Played: what lies over its page and moves with it. */
  children?: ReactNode;
};

/** Words while it opens; `again`: it didn't. */
export type Notice = { words?: string; again?: () => void };
/** Said over a design that takes more than a moment to open. */
export function Opening({ words = "Opening design…" }: { words?: string }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 300);
    return () => clearTimeout(timer);
  }, []);
  return slow ? <View pointerEvents="none" style={s.notice}><Text style={s.quiet}>{words}</Text></View> : null;
}

export const Noticed = ({ notice: { words, again } }: { notice: Notice }) =>
  again ? (
    <View accessibilityRole="alert" style={s.notice}>
      <Text style={s.quiet}>This design didn’t open</Text>
      <Pressable accessibilityRole="button" hitSlop={12} onPress={again}><Text style={s.again}>Try again</Text></Pressable>
    </View>
  ) : <Opening words={words} />;

/** A design, live in the box it's given. */
export function LiveDesign(props: Props) {
  const [tries, setTries] = useState(0);
  return <DesignPage key={`${props.design.url}:${tries}`} {...props} onAgain={() => setTries(tries + 1)} />;
}

function DesignPage({ design, id, screen, shown, page, onNotice, onPull, onPainted, commenting, onSpot, onView, onAgain, children }: Props & { onAgain: () => void }) {
  const { frame, url, w, h, name } = design;
  const { id: session, mac } = useThreadSession();
  const html = useHtml(url, mac || macNow(), widthOf(screen, design), screen === "phone");
  const [ready, setReady] = useState(false);
  const [broken, setBroken] = useState(false);
  const [kept] = useState(() => stateOf(id));
  // One that threw before it was ready still loads, blank as often as not: nothing more it says counts.
  const first = useRef<"ready" | "error">(undefined);
  const view = useRef<DrawingHandle>(null);
  const [own] = useState<Page>(() => ({ key: id, address: onPull ? "" : url, view: () => view.current, second: 0, count: 0 }));
  useEffect(() => {
    if (!page) return;
    page.current = own;
    return () => void (page.current === own && (page.current = null));
  }, [own, page]);

  const failed = broken || html === null;
  const still = failed || !LIVE.test(url);
  useEffect(() => void (still && shown && onPainted?.()), [still, shown]);

  const fail = (error: string) => {
    if (broken || ready) return;
    setBroken(true);
    // Rust tells its agent, once for a page.
    void act(mac, session, { verb: "failed", frame, url, error });
  };
  const onSaid = (said: string, back?: boolean) => {
    if (first.current === "error") return;
    const message = hear(own, said, back);
    if (message?.type === "ready" || message?.type === "error") first.current ??= message.type;
    if (message?.type === "ready") (setReady(true), setBroken(false));
    if (message?.type === "error" && first.current === "error") fail(message.message);
    if (message?.type === "link") Alert.alert("Open this link?", message.url, [{ text: "Cancel", style: "cancel" }, { text: "Open", onPress: () => openLink(message.url, session) }]);
  };
  const opening = shown && !ready && !failed && url.startsWith("mockup://");
  const notice: Notice | null = failed ? { again: onAgain } : opening ? { words: html ? undefined : "Loading design…" } : null;
  useEffect(() => onNotice?.(notice), [failed, opening, html]);
  const picture = pictureOf(design);
  const image = picture ? <ThreadImage {...picture} still={!!onPull} style={{ width: "100%", aspectRatio: w && h ? w / h : 1.6 }} /> : null;
  const top = useRef(false);
  /** Played as its picture alone: how large that shows, and where. */
  const wide = widthOf(screen, design), place = useRef({ y: 0, w: 0 });
  const look = (now: Partial<typeof place.current>) => {
    const { y, w } = Object.assign(place.current, now);
    if (still && w) onView?.({ x: 0, y: -y, z: w / wide, w: wide, h: 0 });
  };
  useEffect(() => look({}), [still]);
  return (
    <View style={StyleSheet.absoluteFill}>
      <View pointerEvents={ready ? "none" : "auto"} style={onPull && StyleSheet.absoluteFill}>
        {onPull ? (
          // Scrolls and closes as its page does.
          <ScrollView contentInsetAdjustmentBehavior="always" keyboardShouldPersistTaps="always" scrollEventThrottle={16} onLayout={(e) => look({ w: e.nativeEvent.layout.width })} onScroll={(e) => look({ y: e.nativeEvent.contentOffset.y })} onScrollBeginDrag={(e) => void (top.current = e.nativeEvent.contentOffset.y <= 0)} onScrollEndDrag={(e) => void (top.current && e.nativeEvent.contentOffset.y < -80 && onPull())}>
            {image}
            {commenting && still ? <Pressable accessibilityLabel="Tap where something should change" onPress={({ nativeEvent: { locationX, locationY } }) => onSpot?.({ x: (locationX * wide) / place.current.w, y: (locationY * wide) / place.current.w })} style={StyleSheet.absoluteFill} /> : null}
          </ScrollView>
        ) : image}
      </View>
      {html !== null ? (
        <DrawingView
          ref={view}
          page={html ?? ""}
          share={`${id}\n${url}`}
          whole={!!onPull}
          kept={kept}
          design={url.split("#")[1] ?? ""}
          shown={shown}
          accessibilityLabel={name}
          pointerEvents={ready ? "auto" : "none"}
          style={[s.page, broken && s.hidden]}
          onSaid={(event) => onSaid(event.nativeEvent.said, event.nativeEvent.back)}
          commenting={commenting}
          onSpot={onSpot && ((event) => onSpot(event.nativeEvent))}
          onView={still || !onView ? undefined : (event) => onView(event.nativeEvent)}
          onPull={onPull}
          onPainted={onPainted}
          onSilent={() => (ready ? (setReady(false), setBroken(true)) : fail("The page never started."))}
        />
      ) : null}
      {children}
      {notice && !onNotice ? <Noticed notice={notice} /> : null}
    </View>
  );
}

const s = StyleSheet.create({
  // A page says its height rounded up: the pixel under its last line stays out of sight.
  page: { position: "absolute", top: 0, left: 0, right: 0, bottom: -1 },
  hidden: { opacity: 0 },
  notice: { position: "absolute", bottom: space(4), alignSelf: "center", flexDirection: "row", alignItems: "center", gap: space(2), height: space(9), paddingHorizontal: space(3.5), borderRadius: radius.capsule, borderWidth: 1, borderColor: color.border, backgroundColor: color.card, boxShadow: shadow.raised },
  quiet: { ...text.label, color: color.mutedForeground },
  again: { ...text.label, color: color.link },
});
