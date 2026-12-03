// A variant's frame on the phone (desktop mockup/frame.tsx's VariantColumn): its live page as the Mac's frame lays it
// out, 1280 by 800, shrunk to fit and pinch-zoomed in Try [phone-polish D139]. A page on the computer comes through
// the link on a port the computer grants for this mockup's pages only [D70]; a one-file page shows sealed, with no
// network, as the Mac's `mockup://` [mockup-rebuild D14]. Brigadier's picture shows first and stands in while the page
// loads or when it won't [D98]. Pins sit on the frame as fractions of its width, as the desktop's, so they line up.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { type GestureResponderEvent, Pressable, StyleSheet, Text, View } from "react-native";
import { MOCKUP_VIEWPORT, type MockupNote } from "../../../app/shared/mockup";
import Site, { SiteView, type SiteViewHandle } from "../../modules/site";
import { localUrl } from "../browser/links";
import { DialogButton } from "../Button";
import { forMac } from "../compose/state";
import { send, shownStream } from "../link";
import { lists } from "../mac/mac";
import { color, fontWeight, radius, space, text } from "../theme";
import { ThreadImage } from "../thread/Image";
import { why } from "./act";

/** The frame's height over its width, as the Mac's checker's viewport. */
export const ASPECT = MOCKUP_VIEWPORT.height / MOCKUP_VIEWPORT.width;
/** A picture's address, `/attachment/<worker>/<id>?v=…`, as the owner and attachment `attachment` reads. */
const shotOf = (shot: string) => /^\/attachment\/([^/]+)\/([^/?]+)/.exec(shot);

export function Picture({ shot, label, style }: { shot: string | null; label: string; style: object }) {
  const at = shot ? shotOf(shot) : null;
  return at ? <ThreadImage owner={at[1]} attachment={at[2]} rev={shot ?? ""} label={label} style={style} whole /> : <View style={[style, { backgroundColor: color.fill }]} />;
}

type Shown = { url: string } | { html: string } | { error: string };

/** What the web view loads for `url`: a granted local page on the stand-in host, a one-file page's HTML, or a web address. */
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
  onDrop,
  onSelect,
  onRetry,
}: {
  worker: string;
  /** Its live page; none: only its picture (dismissed, ended, not drawn). */
  url: string | null;
  picture: string | null;
  label: string;
  /** This variant's pins, and each one's number among the round's. */
  pins: readonly MockupNote[];
  number: (pin: MockupNote) => number;
  /** Annotate: a tap drops a pin. */
  pointing: boolean;
  /** Try: the page takes touches, scrolls and zooms; otherwise it shows inert, as the desktop's cover. */
  trying: boolean;
  selected: string | null;
  onDrop?: (at: { x: number; y: number }) => void;
  onSelect: (id: string) => void;
  onRetry: () => void;
}) {
  const { run } = forMac();
  const view = useRef<SiteViewHandle>(null);
  const [width, setWidth] = useState(0);
  const [shown, setShown] = useState<Shown | null>(null);
  const [load, setLoad] = useState<"loading" | "loaded" | "failed">("loading");
  const [tries, setTries] = useState(0);
  useEffect(() => {
    setShown(null);
    setLoad("loading");
    if (!url) return;
    let live = true;
    void pageOf(run, worker, url).then((page) => live && setShown(page));
    return () => void (live = false);
  }, [worker, url, tries]);
  // A new stream holds no grant: ask again, then load the page afresh.
  const conn = useSyncExternalStore(lists.subscribe, () => (lists.get().ready ? shownStream() : -1));
  const was = useRef(conn);
  useEffect(() => {
    if (conn < 0 || was.current === conn) return;
    was.current = conn;
    if (url && localUrl(url)) setTries((n) => n + 1);
  }, [conn]);
  useEffect(
    () => () => {
      try {
        if (url && localUrl(url)) send({ op: "site_stop" });
      } catch {}
    },
    [],
  );
  // Leaving Try puts the page back to its fit, so pins land where they read.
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
  return (
    <View style={[st.frame, { height: width * ASPECT }]} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      {page ? (
        <SiteView
          key={tries}
          ref={view}
          session={worker}
          url={"url" in page ? page.url : ""}
          html={"html" in page ? page.html : undefined}
          desktop
          style={StyleSheet.absoluteFill}
          onPage={(e) => setLoad(e.nativeEvent.error ? "failed" : e.nativeEvent.loading ? "loading" : "loaded")}
        />
      ) : null}
      {/* Brigadier's picture first, and while its page won't load [phone-polish D98]. */}
      {load !== "loaded" || !page ? <Picture shot={picture} label={label} style={StyleSheet.absoluteFill} /> : null}
      {url && failed ? (
        <View style={st.note}>
          <Text style={st.noteText} numberOfLines={2}>{shown && "error" in shown ? shown.error : "It didn’t load in its frame."}</Text>
          <DialogButton title="Retry" variant="secondary" size="sm" onPress={retry} />
        </View>
      ) : null}
      {!trying ? <Pressable accessibilityLabel={pointing ? `${label}: tap to pin a note` : label} disabled={!pointing} onPress={drop} style={StyleSheet.absoluteFill} /> : null}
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
  frame: { width: "100%", borderRadius: radius.control, overflow: "hidden", backgroundColor: color.fill },
  note: { position: "absolute", left: space(2), right: space(2), bottom: space(2), flexDirection: "row", alignItems: "center", gap: space(2), padding: space(2), borderRadius: radius.control, backgroundColor: color.popover },
  noteText: { ...text.xs, flex: 1, color: color.mutedForeground },
  pin: { position: "absolute", width: PIN, height: PIN, borderRadius: PIN / 2, alignItems: "center", justifyContent: "center", backgroundColor: color.mockupPin, borderWidth: 2, borderColor: color.background },
  pinOn: { borderColor: color.foreground },
  pinText: { ...text.xs, fontWeight: fontWeight.semibold, color: color.primary },
});
