// A mockup on the phone, read only (desktop mockup/live.tsx, bar.tsx): its title, then each variant, drawn by its own
// worker, with its name, its status, what it tries and the screenshot its worker kept.
// The live pages are the Mac's dev server's, which a phone can't reach, so the screenshot stands in for each, as the
// stand-in; notes, Send and Use stay the Mac's.
import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { type Mockup as Read, statusOf, variantName } from "../../../app/shared/mockup";
import { failure } from "../../../app/shared/session/run";
import { forMac } from "../compose/state";
import { color, radius, space } from "../theme";
import { ThreadImage } from "../thread/Image";
import { ErrorLine } from "../thread/rows/parts";
import { Sheet, st } from "./Sheet";
import { isMac } from "../pair/pair";
import { macWord } from "../../../app/shared/files";

/** Polled while open, as the desktop's tabs: Rust pushes no mockup change. */
const POLL_MS = 1500;

/** A screenshot's address, `/attachment/<worker>/<id>?v=…`, as the owner and attachment `attachment` reads. */
const shotOf = (shot: string) => /^\/attachment\/([^/]+)\/([^/?]+)/.exec(shot);

export function Mockup({ worker, onClose }: { worker: string; onClose: () => void }) {
  const { run } = forMac();
  const [read, setRead] = useState<Read | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const poll = () => void run(["mockup", worker]).then((reply) => live && (reply.ok === false ? setError(failure(reply)) : (setError(null), setRead(reply as unknown as Read))));
    poll();
    const timer = setInterval(poll, POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [worker]);
  return (
    <Sheet title={read?.title ?? "Mockup"} onClose={onClose}>
      <ErrorLine error={error} xs />
      {read && read.variants.map((variant) => {
        const at = variant.shot ? shotOf(variant.shot) : null;
        return (
          <View key={variant.letter} style={css.variant}>
            <Text style={st.heading}>{`${variantName(variant)}${read.picked === variant.letter ? " · Picked" : ""}`}</Text>
            <Text style={st.muted}>{statusOf(read, variant)}</Text>
            {variant.why ? <Text style={st.muted}>{variant.why}</Text> : null}
            {at ? <ThreadImage owner={at[1]} attachment={at[2]} rev={variant.shot ?? ""} label={variantName(variant)} style={css.shot} whole /> : <Text style={st.note}>{variant.name ? `No screenshot: it shows on your ${macWord(isMac())}.` : "Drawing…"}</Text>}
          </View>
        );
      })}
    </Sheet>
  );
}

const css = StyleSheet.create({
  variant: { gap: space(1.5) },
  shot: { width: "100%", aspectRatio: 4 / 3, borderRadius: radius.sm, backgroundColor: color.fill },
});
