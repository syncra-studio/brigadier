// The list's search in what chats say, as the desktop's palette has it: each computer in view answers for itself, so one
// that failed or isn't connected is named instead of counting as no matches.
import { useEffect, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
import type { Frame } from "../../../app/shared/client";
import { failure } from "../../../app/shared/session/run";
import { unanswered } from "../act/act";
import { NOT_CONNECTED } from "../powers/powers";
import { linkOf } from "../link";
import type { Hit } from "./layout";
import { st } from "./rows";

const CLOSED: Frame = { ok: false, error: "closed", message: NOT_CONNECTED };
/** One computer's answer: a stream that ended under the question is asked once more on the next. */
async function askOn(pk: string, q: string): Promise<Frame> {
  const link = linkOf(pk);
  let reply = CLOSED;
  for (let tries = 0; tries < 2 && unanswered(reply); tries++) {
    if (!(await link.ready())) return reply;
    reply = await link.ask({ op: "search", q }).catch(() => CLOSED);
  }
  return reply.error === "closed" ? CLOSED : reply;
}

type Answer = { q: string; hits: Hit[]; error?: string };

/** `pks`: the computers in view; `on`: those connected. One that failed is asked again when it reconnects. */
export function useSearch(needle: string, pks: readonly string[], on: ReadonlySet<string>) {
  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  const asked = useRef(new Map<string, string>());
  const now = useRef(needle);
  now.current = needle;
  const targets = pks.filter((pk) => on.has(pk)).join();
  const view = pks.join();
  useEffect(() => {
    if (!needle) return (asked.current.clear(), setAnswers({}));
    const wait = setTimeout(() => {
      for (const pk of targets.split(",").filter(Boolean)) {
        if (asked.current.get(pk) === needle) continue;
        asked.current.set(pk, needle);
        void askOn(pk, needle).then((reply) => {
          // One not kept is asked again: the same words may be typed back.
          const kept = now.current === needle;
          if ((!kept || !reply.ok) && asked.current.get(pk) === needle) asked.current.delete(pk);
          if (!kept) return;
          setAnswers((was) => ({ ...was, [pk]: reply.ok ? { q: needle, hits: (reply.hits ?? []) as Hit[] } : { q: needle, hits: [], error: failure(reply) } }));
        });
      }
    }, 200);
    return () => clearTimeout(wait);
  }, [needle, targets]);
  return useMemo(() => {
    const shown = view.split(",").filter(Boolean);
    const got = (pk: string) => (answers[pk]?.q === needle ? answers[pk] : undefined);
    const live = new Set(targets.split(","));
    const failed = shown.flatMap((pk) => (live.has(pk) && got(pk)?.error ? [{ pk, error: got(pk)!.error! }] : []));
    // One that answered before its stream ended has answered.
    const away = shown.filter((pk) => !live.has(pk) && (!got(pk) || got(pk)!.error));
    const waiting = shown.some((pk) => live.has(pk) && !got(pk));
    return {
      // A connected computer's last hits stay until its new ones land, rather than flash empty.
      hits: { q: needle, hits: shown.flatMap((pk) => ((live.has(pk) ? answers[pk] : got(pk))?.hits ?? []).map((hit) => ({ ...hit, mac: pk }))) },
      failed, away, waiting, settled: !waiting && !failed.length && !away.length,
    };
  }, [answers, needle, view, targets]);
}
export type Search = ReturnType<typeof useSearch>;

/** What the matches below leave out: the computers that failed or aren't connected, by name where there are several. */
export function SearchTrouble({ search: { failed, away }, name, trying }: { search: Search; name: (pk: string) => string | undefined; trying: (pk: string) => boolean }) {
  if (!failed.length && !away.length) return null;
  const on = (pk: string) => (name(pk) ? ` on ${name(pk)}` : "");
  return (
    <View accessibilityLiveRegion="polite">
      {failed.map(({ pk, error }) => <Text key={pk} accessibilityRole="alert" style={st.empty}>{`Couldn't search messages${on(pk)} · ${error}`}</Text>)}
      {away.map((pk) => <Text key={pk} style={st.empty}>{`Searching titles only${on(pk)} · ${trying(pk) ? "reconnecting…" : "offline"}`}</Text>)}
    </View>
  );
}
