// A variant's frame on iPhone: renders the live page via SiteView (1280px desktop viewport, pinch-zoomable in
// Interact mode) with instant screenshot fallback while loading/hydrating, clean reload support, and pin overlays
// in Annotate mode. Proxy grants stay alive across variant swipes (closed once when leaving Mockup.tsx).
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { type GestureResponderEvent, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { MOCKUP_VIEWPORT, type MockupNote } from "../../../app/shared/mockup";
import Site, { SiteView, type SiteViewHandle } from "../../modules/site";
import { localUrl } from "../browser/links";
import { DialogButton } from "../Button";
import { forMac } from "../compose/state";
import { shownStream } from "../link";
import { lists } from "../mac/mac";
import { color, fontWeight, radius, space, text } from "../theme";
import { ThreadImage } from "../thread/Image";
import { why } from "./act";

export const ASPECT = MOCKUP_VIEWPORT.height / MOCKUP_VIEWPORT.width;
const shotOf = (shot: string) => /^\/attachment\/([^/]+)\/([^/?]+)/.exec(shot);

export function Picture({ shot, label, style }: { shot: string | null; label: string; style: object }) {
  const at = shot ? shotOf(shot) : null;
  return at ? <ThreadImage owner={at[1]} attachment={at[2]} rev={shot ?? ""} label={label} style={style} whole /> : <View style={[style, { backgroundColor: color.fill }]} />;
}

type Shown = { url: string } | { html: string } | { error: string };

async function pageOf(run: ReturnType<typeof forMac>["run"], worker: string, url: string): Promise<Shown> {
  const one = /^mockup:\/\/[^/]+\/(\d+)\/([A-F])/.exec(url);
  if (one) {
    const reply = await run(["mockup", worker, "page", one[1]!, one[2]!]);
    return reply.ok ? { html: String(reply.html) } : { error: why(reply) };
  }
  if (!localUrl(url)) return { url };
  if (!Site.supported()) return { error: "Opening a page on your computer needs iOS 17 or later." };
  const at = new URL(url);
  const reply = await run(["site", worker, at.port || "80"]);
  return reply.ok ? { url: `http://brig.test:${at.port || "80"}${at.pathname}${at.search}${at.hash}` } : { error: why(reply) };
}

export function Frame({
  worker,
  url,
  picture,
  label,
  pins,
  number,
  pointing,
  trying,
  selected,
  reloadKey = 0,
  maxHeight,
  onDrop,
  onSelect,
  onRetry,
}: {
  worker: string;
  url: string | null;
  picture: string | null;
  label: string;
  pins: readonly MockupNote[];
  number: (pin: MockupNote) => number;
  pointing: boolean;
  trying: boolean;
  selected: string | null;
  reloadKey?: number;
  maxHeight?: number;
  onDrop?: (at: { x: number; y: number }) => void;
  onSelect: (id: string) => void;
  onRetry: () => void;
}) {
  const { width: screenW } = useWindowDimensions();
  const { run } = forMac();
  const view = useRef<SiteViewHandle>(null);
  const [width, setWidth] = useState(Math.max(200, screenW - space(6)));
  const [shown, setShown] = useState<Shown | null>(null);
  const [load, setLoad] = useState<"loading" | "loaded" | "failed">("loading");
  const [painted, setPainted] = useState(false);
  const [tries, setTries] = useState(0);

  useEffect(() => {
    setShown(null);
    setLoad("loading");
    setPainted(false);
    if (!url) return;
    let live = true;
    void pageOf(run, worker, url).then((page) => live && setShown(page));
    return () => void (live = false);
  }, [worker, url, tries, reloadKey]);

  // Brief settle after didFinish so SPA dev servers hydrate before swapping off the screenshot fallback.
  useEffect(() => {
    if (load !== "loaded") return void setPainted(false);
    const t = setTimeout(() => setPainted(true), 220);
    return () => clearTimeout(t);
  }, [load]);

  const conn = useSyncExternalStore(lists.subscribe, () => (lists.get().ready ? shownStream() : -1));
  const was = useRef(conn);
  useEffect(() => {
    if (conn < 0 || was.current === conn) return;
    was.current = conn;
    if (url && localUrl(url)) setTries((n) => n + 1);
  }, [conn]);

  // Leaving Interact puts the page back to fit so pin coordinates stay aligned with desktop.
  useEffect(() => {
    if (!trying) void Promise.resolve().then(() => view.current?.fit()).catch(() => {});
  }, [trying]);

  const retry = () => (setTries((n) => n + 1), onRetry());
  const drop = (event: GestureResponderEvent) => {
    if (!width) return;
    const { locationX, locationY } = event.nativeEvent;
    onDrop?.({ x: Math.min(1, Math.max(0, locationX / width)), y: Math.min(ASPECT, Math.max(0, locationY / width)) });
  };
  const page = shown && !("error" in shown) ? shown : null;
  const failed = load === "failed" || (shown && "error" in shown);
  const frameHeight = maxHeight ? Math.min(width * ASPECT, maxHeight) : width * ASPECT;

  return (
    <View style={[st.frame, { height: frameHeight }]} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      {page ? (
        <SiteView
          key={`${tries}-${reloadKey}`}
          ref={view}
          session={worker}
          url={"url" in page ? page.url : ""}
          html={"html" in page ? page.html : undefined}
          desktop
          style={StyleSheet.absoluteFill}
          onPage={(e) => setLoad(e.nativeEvent.error ? "failed" : e.nativeEvent.loading ? "loading" : "loaded")}
        />
      ) : null}
      {!painted || !page ? <Picture shot={picture} label={label} style={StyleSheet.absoluteFill} /> : null}
      {url && failed ? (
        <View style={st.note}>
          <Text style={st.noteText} numberOfLines={2}>{shown && "error" in shown ? shown.error : "It didn’t load in its frame."}</Text>
          <DialogButton title="Retry" variant="secondary" size="sm" onPress={retry} />
        </View>
      ) : null}
      {/* Only cover the live frame in Pin Note mode; in Interact mode let WKWebView or fallback Picture take touches! */}
      {pointing ? <Pressable accessibilityLabel={`${label}: tap to pin a note`} onPress={drop} style={StyleSheet.absoluteFill} /> : null}
      {pins.map((pin) => (
        <Pressable
          key={pin.id}
          accessibilityRole="button"
          accessibilityLabel={`Note ${number(pin)}: ${pin.text || "empty"}`}
          onPress={() => onSelect(pin.id)}
          hitSlop={space(2)}
          style={[st.pin, { left: pin.x * width - PIN / 2, top: pin.y * width - PIN / 2 }, selected === pin.id && st.pinOn]}
        >
          <Text style={st.pinText}>{number(pin)}</Text>
        </Pressable>
      ))}
    </View>
  );
}

const PIN = 24;
const st = StyleSheet.create({
  frame: { width: "100%", borderRadius: radius.control, overflow: "hidden", backgroundColor: color.fill, borderWidth: StyleSheet.hairlineWidth, borderColor: color.border },
  note: { position: "absolute", left: space(2), right: space(2), bottom: space(2), flexDirection: "row", alignItems: "center", gap: space(2), padding: space(2), borderRadius: radius.control, backgroundColor: color.popover },
  noteText: { ...text.xs, flex: 1, color: color.mutedForeground },
  pin: { position: "absolute", width: PIN, height: PIN, borderRadius: PIN / 2, alignItems: "center", justifyContent: "center", backgroundColor: color.mockupPin, borderWidth: 2, borderColor: color.background },
  pinOn: { borderColor: color.foreground },
  pinText: { ...text.xs, fontWeight: fontWeight.semibold, color: color.primary },
});
