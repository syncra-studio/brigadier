// A drawing's page, as the desktop's thread/drawing-frame.tsx: put together here, shown sealed by modules/drawing, and
// what it says checked (shared/draw.ts).
import { type ComponentRef, type RefObject, useContext, useEffect, useRef, useState } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import { type DrawTheme, fromPage, type FromPage, type ToPage } from "../../../app/shared/draw";
import { type DrawingHandle, DrawingView } from "../../modules/drawing";
import { Reveal } from "../kit";
import { draw } from "../theme";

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

const pageOf = (fragment: string, scale: number) =>
  `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${POLICY}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no"><style>${draw.css}${PHONE}:root{${Object.entries(varsAt(scale)).map(([name, size]) => `${name}:${size};`).join("")}}</style><script>${OLDER}${draw.js}</script></head><body>${fragment}</body></html>`;

/** What a page filled in, by drawing, and its height, by revision: a page that comes back starts from both. */
const states = new Map<string, string>();
const heights = new Map<string, number>();
function keep<T>(map: Map<string, T>, key: string, value: T) {
  map.delete(key);
  map.set(key, value);
  if (map.size > 200) map.delete(map.keys().next().value!);
}

/** The height a page last had, or as the desktop's before it says one. */
export const heightOf = (revision: string) => Math.max(heights.get(revision) ?? 96, 1);

export const tell = (page: DrawingHandle | null, message: ToPage) => void page?.tell(JSON.stringify({ brigadier: 1, ...message })).catch(() => undefined);

/** `keptBy`: whose filled-in state it is, one for all of a drawing's revisions. `onSilent`: it never started. */
export function DrawingPage({ ref, fragment, revision, keptBy, locked, onSaid, onSilent }: {
  ref: RefObject<DrawingHandle | null>;
  fragment: string;
  revision: string;
  keptBy: string;
  locked: boolean;
  onSaid: (said: FromPage) => void;
  onSilent: () => void;
}) {
  const scale = Math.min(useWindowDimensions().fontScale, LARGEST);
  const reveal = useContext(Reveal);
  const box = useRef<ComponentRef<typeof View>>(null);
  const [height, setHeight] = useState(() => heightOf(revision));
  const [page] = useState(() => pageOf(fragment, scale));
  const [kept] = useState(() => states.get(keptBy) ?? "");
  useEffect(() => tell(ref.current, { type: "theme", theme: themeAt(scale) }), [ref, scale]);

  const hear = (text: string) => {
    const said = fromPage(JSON.parse(text));
    if (!said) return;
    if (said.type === "height") {
      keep(heights, revision, said.px);
      setHeight(heightOf(revision));
    } else if (said.type === "state") keep(states, keptBy, said.state);
    else {
      if (said.type === "ready") {
        tell(ref.current, { type: "init", state: states.get(keptBy) ?? null, theme: themeAt(scale) });
        if (locked) tell(ref.current, { type: "lock" });
      }
      onSaid(said);
    }
  };
  // Where the field is, not the whole page: the thread brings that up over the keyboard.
  const field = ({ top, height: high }: { top: number; height: number }) =>
    reveal?.({ measureInWindow: (done) => box.current?.measureInWindow((x, y, width) => done(x, y + top, width, high)) });
  return (
    <View ref={box} collapsable={false} style={{ width: "100%", height }}>
      <DrawingView ref={ref} page={page} kept={kept} style={StyleSheet.absoluteFill} onSaid={(event) => hear(event.nativeEvent.said)} onField={(event) => field(event.nativeEvent)} onSilent={onSilent} />
    </View>
  );
}
