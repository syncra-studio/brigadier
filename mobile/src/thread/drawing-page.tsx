// A drawing's page, as the desktop's thread/drawing-frame.tsx: put together here, shown sealed by modules/drawing, and
// what it says checked (shared/draw.ts).
import { type ComponentRef, type RefObject, useContext, useEffect, useRef, useState } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import Reanimated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { DRAW_WORDS as D, type DrawTheme, fromPage, type FromPage, type ToPage } from "../../../app/shared/draw";
import { type DrawingHandle, DrawingView } from "../../modules/drawing";
import { onForget } from "../cache";
import { Shimmer } from "../compose/motion";
import { Reveal } from "../kit";
import { color, draw, radius, text } from "../theme";

/** Nothing from outside the page; ios/DrawingView.swift stops what a policy can't. */
const POLICY = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'";
/** What is too wide scrolls in the body: the page itself never moves. iOS zooms in on a field with text under 16. */
const PHONE = "html{overflow:hidden}body{overflow:auto hidden}input,select,textarea{font-size:max(calc(var(--spacing) * 4),var(--text-sm))}";
/** iOS before 17.4 doesn't have what the kit asks an element. */
const OLDER = "Element.prototype.checkVisibility??=function(){return this.getClientRects().length>0};";

/** The app's largest text (modules/link/ios/TextCap.swift): React Native names a size past it when it changes live. */
const LARGEST = 1.353;

/** The text's sizes at the phone's own text size. */
const varsAt = (scale: number) => Object.fromEntries(Object.entries(draw.text).map(([name, size]) => [name, `calc(${size} * ${scale})`]));
const themeAt = (scale: number): DrawTheme => ({ scheme: "dark", vars: varsAt(scale) });

/** With no `fragment`, one still being written: what there is of it is told it, and it draws that (app/shared/draw/live.js). */
const pageOf = (fragment: string | undefined, scale: number, full?: boolean) =>
  `<!doctype html><html${full ? " data-full" : ""}><head><meta http-equiv="Content-Security-Policy" content="${POLICY}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no"><style>${draw.css}${PHONE}:root{${Object.entries(varsAt(scale)).map(([name, size]) => `${name}:${size};`).join("")}}</style><script>${OLDER}${draw.js}${fragment === undefined ? draw.live : ""}</script></head><body${fragment === undefined ? " inert" : ""}>${fragment ?? ""}</body></html>`;

/** What a page filled in, and its height, by drawing: a page that comes back starts from both, also after a restart. */
const states = keptOn<string>("drawing-states");
const heights = keptOn<number>("drawing-heights");
function keptOn<T>(place: string) {
  const map = new Map<string, T>(Object.entries(JSON.parse(localStorage.getItem(place) ?? "{}")));
  const save = () => localStorage.setItem(place, JSON.stringify(Object.fromEntries(map)));
  onForget.add((mac) => {
    for (const key of map.keys()) if (JSON.parse(key)[0] === mac) map.delete(key);
    save();
  });
  return {
    get: (key: string) => map.get(key),
    has: (key: string) => map.has(key),
    keep: (key: string, value: T) => {
      map.delete(key);
      map.set(key, value);
      if (map.size > 200) map.delete(map.keys().next().value!);
      save();
    },
  };
}

/** As high as most drawings are, and as one still being written is at the least. */
const USUAL = 240;
const GROW_MS = 200;
/** The height a drawing last had, or as the desktop's before it says one. */
export const heightOf = (keptBy: string) => Math.max(heights.get(keptBy) ?? USUAL, 1);

export const stateOf = (keptBy: string) => states.get(keptBy);

/** Where a drawing will be, from its first moment on: quiet, as high as it was or as most are. */
export const Room = ({ high = USUAL }: { high?: number }) => <View style={[room.box, { height: high }]}><Shimmer style={room.words}>{D.making}</Shimmer></View>;

export const tell = (page: DrawingHandle | null, message: ToPage) => void page?.tell(JSON.stringify({ brigadier: 1, ...message })).catch(() => undefined);

/**
 * `keptBy`: whose filled-in state and height it is, one for all of a drawing's revisions. `full`: in the full view. `onSilent`: it never started.
 * `live`: with no `fragment`, a page still being written, or that was as this began: `written` is all of it so far, drawn as it grows.
 */
export function DrawingPage({ ref, fragment, live, written, keptBy, locked, full, onSaid, onSilent }: {
  ref: RefObject<DrawingHandle | null>;
  fragment?: string;
  live?: "writing" | "done";
  written?: string;
  keptBy: string;
  locked: boolean;
  full?: boolean;
  onSaid: (said: FromPage) => void;
  onSilent: () => void;
}) {
  const scale = Math.min(useWindowDimensions().fontScale, LARGEST);
  const reveal = useContext(Reveal);
  const box = useRef<ComponentRef<typeof View>>(null);
  const [height, setHeight] = useState(() => heightOf(keptBy));
  /** The highest it was while it's written: it only grows till then. */
  const [most, setMost] = useState(USUAL);
  const [measured, setMeasured] = useState(false);
  /** How often it said it started: anew each time it comes back near the screen. */
  const [ready, setReady] = useState(0);
  /** The last of `written`: its row lets it go some time after it's done. */
  const source = useRef("");
  useEffect(() => {
    if (written !== undefined) source.current = written;
    if (ready && live) tell(ref.current, { type: "draw", html: source.current, done: live === "done" });
  }, [ref, ready, live, written]);
  const [page] = useState(() => pageOf(fragment, scale, full));
  const [kept] = useState(() => states.get(keptBy) ?? "");
  useEffect(() => tell(ref.current, { type: "theme", theme: themeAt(scale) }), [ref, scale]);

  const hear = (text: string) => {
    const said = fromPage(JSON.parse(text));
    // One still written shows once there is something to see.
    if (!said || (said.type === "height" && !said.px && live === "writing")) return;
    if (said.type === "height") {
      if (!full) heights.keep(keptBy, said.px);
      setHeight(Math.max(said.px, 1));
      setMost(Math.max(most, said.px));
      setMeasured(true);
      onSaid(said);
    } else if (said.type === "state") states.keep(keptBy, said.state);
    // iOS closes the full view itself.
    else if (said.type !== "escape") {
      if (said.type === "ready") {
        tell(ref.current, { type: "init", state: states.get(keptBy) ?? null, theme: themeAt(scale) });
        if (locked) tell(ref.current, { type: "lock" });
        setReady(ready + 1);
      }
      onSaid(said);
    }
  };
  // Where the field is, not the whole page: the thread brings that up over the keyboard. What the page grows by after
  // is the field's own, as it's typed in.
  const field = ({ top, height: high }: { top: number; height: number }) =>
    full || reveal?.({ measureInWindow: (done) => box.current?.measureInWindow((x, y, width, tall) => done(x, y + top, width, high + tall - height)) });
  const high = live === "writing" ? most : height;
  const grown = useSharedValue(high);
  useEffect(() => void (grown.value = withTiming(high, { duration: GROW_MS })), [grown, high]);
  const growing = useAnimatedStyle(() => ({ height: grown.value }));
  return (
    <Reanimated.View ref={box} collapsable={false} style={[{ width: "100%", height: high }, live && growing]}>
      {!measured && (heights.has(keptBy) && !live ? <View style={[room.box, StyleSheet.absoluteFill]} /> : <Room />)}
      <DrawingView ref={ref} page={page} kept={kept} style={[StyleSheet.absoluteFill, !measured && { opacity: 0 }]} onSaid={(event) => hear(event.nativeEvent.said)} onField={(event) => field(event.nativeEvent)} onSilent={onSilent} />
    </Reanimated.View>
  );
}

const room = StyleSheet.create({
  box: { alignItems: "center", justifyContent: "center", borderRadius: radius.row, backgroundColor: color.fillSubtle },
  words: { ...text.sm, color: color.mutedForeground },
});
