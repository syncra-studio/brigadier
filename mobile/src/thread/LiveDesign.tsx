// A mockup design's live page, as the desktop's mockup/frame.tsx: its file comes from the computer once and stays on
// the phone, shown sealed by modules/drawing. Its picture is there till the page is, and when it won't start.
import { type ComponentRef, type RefObject, useContext, useEffect, useRef, useState } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { DESIGN_CSP, withHelper } from "../../../app/shared/design-helper";
import { File } from "expo-file-system";
import type { BoardDesign, BoardFrame } from "../../../app/shared/mockup";
import { type DrawingHandle, DrawingView } from "../../modules/drawing";
import { openLink } from "../browser/links";
import { macNow } from "../link";
import { Reveal } from "../kit";
import { color, radius, shadow, space, text } from "../theme";
import { act, hear, heightKnown, type Page, stateOf, useConnected } from "./design";
import { imageUri, type Picture, ThreadImage } from "./Image";
import { useThreadSession } from "./session-context";

/** A `shot`, `/attachment/<owner>/<id>?v=<ms>`, as the thread's pictures load one. */
export function pictureOf(f: Pick<BoardFrame, "shot" | "name">): Picture | null {
  const m = f.shot ? /\/attachment\/([^/]+)\/([^?]+)(?:\?v=(\d+))?/.exec(f.shot) : null;
  return m ? { owner: m[1], attachment: m[2]!, rev: m[3] ?? "", label: f.name } : null;
}

/** `wide`: a page wider than its place, shrunk whole to fit; played, it zooms in (modules/drawing). */
const head = (wide?: number) => `<!doctype html><meta http-equiv="Content-Security-Policy" content="${DESIGN_CSP}"><meta charset="utf-8"><meta name="viewport" content="${wide ? `width=${wide},maximum-scale=2` : "width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,shrink-to-fit=no"}"><style>html{-webkit-text-size-adjust:100%}</style>`;

/** A live page's address: whose it is, and which. A board from before those has only pictures. */
const LIVE = /^mockup:\/\/([^/]+)\/p(\d+)\/page/;

/** A design's page, from the phone's own copy or brought over; null till then, and for a board from before live designs. */
function useHtml(url: string, mac: string, wide?: number) {
  const connected = useConnected();
  const [html, setHtml] = useState<string | null>();
  useEffect(() => {
    const [, owner, n] = LIVE.exec(url) ?? [];
    if (!owner || html) return;
    setHtml(undefined);
    let live = true;
    void imageUri(owner, `board/pages/${n}.html`, "text/html", "", mac)
      .then((uri) => (uri ? new File(uri).text() : null))
      // A wide page's own viewport would win over ours.
      .then((page) => live && setHtml(page ? head(wide) + withHelper(wide ? page.replace(/<meta[^>]*\bviewport\b[^>]*>/gi, "") : page, color.mockupPin) : null))
      .catch(() => live && setHtml(null));
    return () => void (live = false);
  }, [url, mac, connected]);
  return html;
}

type Props = { width: number; /** `scaleOf`. */ scale: number; design: BoardDesign; id: string; /** Not a neighbour made ready out of sight. */ shown: boolean; page: RefObject<Page | null>; /** One wider than its place: how wide, and how far it's scrolled. */ onSide: (side: { x: number; width: number }) => void; /** Played: it has the whole screen and scrolls in itself, and tells when it's pulled down from its top. */ onPull?: () => void; /** Played: its page has painted as the one shown, or there's only its picture. */ onPainted?: () => void };

/** Said over a design that takes more than a moment to open. */
export function Opening({ words = "Opening design…" }: { words?: string }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 300);
    return () => clearTimeout(timer);
  }, []);
  return slow ? <View pointerEvents="none" style={s.notice}><Text style={s.quiet}>{words}</Text></View> : null;
}

/** A design, live in the box it's given. `id`: `designKey`. `page` gets it, for `under`. */
export function LiveDesign(props: Props) {
  const [tries, setTries] = useState(0);
  return <DesignPage key={`${props.design.url}:${tries}`} {...props} onAgain={() => setTries(tries + 1)} />;
}

function DesignPage({ width, scale, design, id, shown, page, onSide, onPull, onPainted, onAgain }: Props & { onAgain: () => void }) {
  const { frame, url, w, h, name } = design;
  const { id: session, mac } = useThreadSession();
  const html = useHtml(url, mac || macNow(), scale < 1 ? w || 1440 : undefined);
  const [ready, setReady] = useState(false);
  const [broken, setBroken] = useState(false);
  const [kept] = useState(() => stateOf(id));
  // One that threw before it was ready still loads, blank as often as not: nothing more it says counts.
  const first = useRef<"ready" | "error">(undefined);
  const view = useRef<DrawingHandle>(null);
  const box = useRef<ComponentRef<typeof View>>(null);
  const reveal = useContext(Reveal);
  const [own] = useState<Page>(() => ({ key: id, address: onPull ? "" : `${width}:${url}`, scale, view: () => view.current, second: 0, count: 0 }));
  // One opened before has its height at once, not a screen's first.
  const [sized] = useState(() => heightKnown(own.address));
  useEffect(() => {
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
  // Where the field is, not the whole page: the thread brings that up over the keyboard.
  const onField = ({ top, height }: { top: number; height: number }) =>
    reveal?.({ measureInWindow: (done) => box.current?.measureInWindow((x, y, width) => done(x, y + top * scale, width, height * scale)) });
  const picture = pictureOf(design);
  const image = picture ? <ThreadImage {...picture} still={!!onPull} style={{ width: "100%", aspectRatio: w && h ? w / h : 1.6 }} /> : null;
  const top = useRef(false);
  return (
    <View ref={box} collapsable={false} style={StyleSheet.absoluteFill}>
      <View pointerEvents={ready ? "none" : "auto"} style={onPull && StyleSheet.absoluteFill}>
        {onPull ? (
          // Scrolls and closes as its page does.
          <ScrollView contentInsetAdjustmentBehavior="always" onScrollBeginDrag={(e) => void (top.current = e.nativeEvent.contentOffset.y <= 0)} onScrollEndDrag={(e) => void (top.current && e.nativeEvent.contentOffset.y < -80 && onPull())}>
            {image}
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
          style={[s.page, !ready && !sized && !onPull && { height: width === 393 ? 852 : 900 * scale }, broken && s.hidden]}
          onSaid={(event) => onSaid(event.nativeEvent.said, event.nativeEvent.back)}
          onField={(event) => onField(event.nativeEvent)}
          onSide={(event) => onSide(event.nativeEvent)}
          onPull={onPull}
          onPainted={onPainted}
          onSilent={() => (ready ? (setReady(false), setBroken(true)) : fail("The page never started."))}
        />
      ) : null}
      {shown && !ready && !failed && url.startsWith("mockup://") && <Opening words={html ? undefined : "Loading design…"} />}
      {failed ? (
        <View accessibilityRole="alert" style={s.notice}>
          <Text style={s.quiet}>This design didn’t open</Text>
          <Pressable accessibilityRole="button" hitSlop={12} onPress={onAgain}><Text style={s.again}>Try again</Text></Pressable>
        </View>
      ) : null}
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
