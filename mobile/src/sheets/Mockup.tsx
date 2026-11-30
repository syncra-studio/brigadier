// A mockup's tab on the phone, read only (desktop mockup/live.tsx, mockup.tsx): its title and status, then each round,
// newest first, with each variant's name, what it tries and the screenshot its worker kept, and the notes sent on it.
// The live pages are the Mac's dev server's, which a phone can't reach, so the screenshot stands in for each, as the
// desktop's own fallback; notes, Send and Use stay the Mac's.
import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { type Mockup as Read, mockupOf, slots, statusOf } from "../../../app/shared/mockup";
import { failure } from "../../../app/shared/session/run";
import { forMac } from "../compose/state";
import { color, radius, space } from "../theme";
import { ThreadImage } from "../thread/Image";
import { ErrorLine } from "../thread/rows/parts";
import { Sheet, st } from "./Sheet";
import { isMac } from "../pair/pair";
import { macWord } from "../../../app/shared/files";

/** Polled while open, as the desktop's tab: Rust pushes no mockup change. */
const POLL_MS = 1500;

/** A screenshot's address, `/attachment/<worker>/<id>?v=…`, as the owner and attachment `attachment` reads. */
const shotOf = (shot: string) => /^\/attachment\/([^/]+)\/([^/?]+)/.exec(shot);

export function Mockup({ worker, onClose }: { worker: string; onClose: () => void }) {
  const { run } = forMac();
  const [read, setRead] = useState<Read | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const poll = () => void run(["mockup", worker]).then((reply) => live && (reply.ok === false && reply.error !== "old" ? setError(failure(reply)) : (setError(null), setRead(mockupOf(reply as unknown as Partial<Read>)))));
    poll();
    const timer = setInterval(poll, POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [worker]);
  const rounds = read ? read.rounds.map((round, at) => ({ round, n: at + 1 })).reverse() : [];
  return (
    <Sheet title={read?.title ?? "Mockup"} description={read ? (statusOf(read) ?? undefined) : undefined} onClose={onClose}>
      <ErrorLine error={error} xs />
      {rounds.map(({ round, n }) => (
        <View key={n} style={css.round}>
          {read!.rounds.length > 1 ? <Text style={st.heading}>Round {n}</Text> : null}
          {slots(read!, round).map((variant) => {
            const at = variant.shot ? shotOf(variant.shot) : null;
            const picked = read!.picked === variant.letter && (read!.pickedRound ?? read!.rounds.length) === n;
            return (
              <View key={variant.letter} style={css.variant}>
                <Text style={st.heading}>{`${variant.letter}${variant.name ? ` · ${variant.name}` : ""}${picked ? " · Picked" : ""}`}</Text>
                {variant.why ? <Text style={st.muted}>{variant.why}</Text> : null}
                {at ? <ThreadImage owner={at[1]} attachment={at[2]} rev={variant.shot ?? ""} label={`${variant.letter} ${variant.name}`} style={css.shot} whole /> : <Text style={st.note}>{variant.name ? `No screenshot: it shows on your ${macWord(isMac())}.` : "Drawing…"}</Text>}
              </View>
            );
          })}
          {round.sent.map((note) => (
            <Text key={note.id} style={st.muted}>{`On ${note.variant}: ${note.text}`}</Text>
          ))}
        </View>
      ))}
    </Sheet>
  );
}

const css = StyleSheet.create({
  round: { gap: space(3) },
  variant: { gap: space(1.5) },
  shot: { width: "100%", aspectRatio: 4 / 3, borderRadius: radius.sm, backgroundColor: color.fill },
});
