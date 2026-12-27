// A drawing in the chat, as the desktop's thread/drawing.tsx: being drawn, on the page under its title, as a form in
// its box, or the record of its answer.
import { File } from "expo-file-system";
import { type ReactNode, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { StyleSheet, Text, View } from "react-native";
import { DRAW_WORDS as D, drawAnswerArgs, drawFailedArgs, type Drawing, drawSkipArgs, type DrawValue, type FromPage } from "../../../../app/shared/draw";
import { useAnswering } from "../../../../app/shared/draw-answer";
import { sends } from "../../../../app/shared/session/sent";
import { liveLine } from "../../../../app/shared/session/turn";
import type { Item } from "../../../../app/shared/thread";
import type { DrawingHandle } from "../../../modules/drawing";
import { Expand } from "../../../../app/ui/src/icons";
import { DialogButton } from "../../Button";
import { Shimmer } from "../../compose/motion";
import { forMac, newId } from "../../compose/state";
import { Card } from "../../kit";
import { macNow } from "../../link";
import { lists } from "../../mac/mac";
import { refusal } from "../../powers/powers";
import { settings } from "../../settings/state";
import { Sheet } from "../../sheets/Sheet";
import { color, fontWeight, space, text, touch } from "../../theme";
import { DrawingPage, heightOf, Room, stateOf, tell } from "../drawing-page";
import { usePicture } from "../Image";
import { useThreadSession } from "../session-context";
import { AnsweredCard } from "./drawing-answer";
import { ErrorLine, Live, s } from "./parts";

const LOST = "Your answer may not have reached your computer";

/** Sends an answer and gives back what went wrong; none while this thread isn't live. */
function useAnswerRun(session?: string, mac?: string) {
  const open = useThreadSession();
  // Live only in its own loaded thread.
  const live = open.id === session && open.session !== null;
  const ready = useSyncExternalStore(lists.subscribe, () => lists.get().ready && lists.get().mac === mac);
  if (!mac || !ready || !live) return undefined;
  return async (args: string[]) => {
    if (macNow() !== mac) return D.couldntSend;
    const reply = await forMac(mac).run(args).catch(() => null);
    return reply?.ok ? null : !reply || reply.error === "closed" ? LOST : refusal(reply);
  };
}

/** Revisions the user asked for again, till a new one takes their place. */
const asked = new Set<string>();

function Failed({ item, session, mac, able }: { item: Drawing; session?: string; mac?: string; able: boolean }) {
  const revision = JSON.stringify([mac, session, item.drawing, item.rev]);
  const [again, setAgain] = useState(() => asked.has(revision));
  const { uncertain, sends: sending, run } = forMac(mac);
  const going = useSyncExternalStore(uncertain.subscribe, () => uncertain.goingOf(session ?? ""));
  const state = useSyncExternalStore(lists.subscribe, () => lists.get().rows.find((row) => row.id === session)?.state);
  if (again && (sends(going).some((each) => each.stuck === undefined) || liveLine(state) !== null)) return <Live>{D.drawing(item.title, true)}</Live>;
  const redraw = () => {
    asked.add(revision);
    setAgain(true);
    void sending.sendMessage(run, session!, D.again(item.title));
  };
  return (
    <View style={d.failed}>
      <Text style={s.row}>{D.failed}</Text>
      {able && <DialogButton title={D.retry} variant="link-blue" size="inline" onPress={redraw} />}
    </View>
  );
}

type Shown = Omit<Parameters<typeof DrawingPage>[0], "fragment" | "live" | "written">;

/** The page once its HTML is here, from the disk or the computer; till then as high as it was. */
function Fetched({ session, item, ...page }: Shown & { session: string; item: Drawing }) {
  const { uri, failed, retry } = usePicture({ owner: session, attachment: `drawings/${item.drawing}/${item.rev}`, mime: "text/html", label: item.title });
  const fragment = useMemo(() => {
    try {
      return uri && new File(uri).textSync();
    } catch {
      return null;
    }
  }, [uri]);
  if (fragment) return <DrawingPage fragment={fragment} {...page} />;
  if (!failed && !uri) return <Room high={heightOf(page.keptBy)} />;
  return (
    <View style={d.failed}>
      <Text style={s.row}>Couldn’t load</Text>
      <DialogButton title={D.retry} variant="link-blue" size="inline" onPress={retry} />
    </View>
  );
}

export function DrawingRow({ item, session, mac }: { item: Extract<Item, { kind: "drawing" }>; session?: string; mac?: string }) {
  const off = useSyncExternalStore(settings.subscribe, () => settings.get()?.a2ui) === false;
  const run = useAnswerRun(session, mac);
  const { drawing, rev, title, ask } = item;
  // Where it can be answered from: not a fork's copy, nor with no connection.
  const able = run && !item.inherited ? session : undefined;
  const key = JSON.stringify([mac, session, drawing]);
  const { answer, send, retry, edit } = useAnswering({ draftKey: key, answer: item.answer, run: able ? run : undefined });
  const [broken, setBroken] = useState(0);
  const [filled, setFilled] = useState<{ rev: number; values: DrawValue[]; valid: boolean }>();
  const [missing, setMissing] = useState(false);
  // One seen while it's written is drawn in the page it began in, also once done; any other fetches its revision.
  const [live, setLive] = useState<"writing" | "done" | null>(rev === 0 ? "writing" : null);
  if (live === "writing" && rev > 0) setLive(rev === 1 && item.page !== undefined ? "done" : null);
  // An answer takes the page away: opened again once its row let the source go, it loads its revision.
  else if (live === "done" && (rev !== 1 || (answer && item.page === undefined))) setLive(null);
  const [begun, setBegun] = useState(false);
  const page = useRef<DrawingHandle>(null);
  const whole = useRef<DrawingHandle>(null);
  const [full, setFull] = useState(false);
  // The page in the chat starts anew once the full view has closed, from what was done there, if anything was.
  const [seen, setSeen] = useState(0);
  const done = () => JSON.stringify([stateOf(key), filled]);
  const before = useRef("");

  if (answer) {
    const rows = (answer.values ?? []).map(({ label, name, value }) => ({ label: label || name, value: value || D.blank }));
    return <AnsweredCard title={title} rows={rows} answer={answer} onRetry={retry} onEdit={edit} />;
  }
  if (item.failed || (rev > 0 && broken === rev)) return off && rev === 0 ? null : <Failed item={item} session={session} mac={mac} able={able !== undefined} />;
  // Turned off while one was being drawn: nothing new shows.
  if ((rev === 0 || !session) && off) return null;

  const fail = (error: string) => {
    setBroken(rev);
    if (able) void run!(drawFailedArgs(able, drawing, rev, error));
  };
  const onSaid = (said: FromPage) => {
    if (said.type === "error") fail(said.message);
    else if (said.type === "height") setBegun(true);
    else if (said.type === "values") {
      setFilled({ rev, values: said.values, valid: said.valid });
      if (said.valid) setMissing(false);
    } else if (said.type === "ask" && able) {
      // Only a real press gets this far: ios/DrawingView.swift.
      const { sends: sending, run: runner } = forMac(mac);
      void sending.sendMessage(runner, able, said.text);
    }
  };
  const its = { keptBy: key, locked: Boolean(ask && item.inherited), onSaid, onSilent: () => fail(D.silent) };
  const fetched = session && { session, item, ...its };
  const shown = !fetched ? <Room /> : (
    <>
      {live && !seen ? <DrawingPage key="live" ref={page} live={live} written={item.page} {...its} /> : <Fetched key={`${rev} ${seen}`} ref={page} {...fetched} />}
      {full && <Sheet title={title} onClose={() => (setFull(false), before.current !== done() && setSeen(seen + 1))}><Fetched key={rev} ref={whole} full {...fetched} /></Sheet>}
    </>
  );
  const head = (
    <View style={d.head}>
      <Text accessibilityRole="header" style={d.title}>{title}</Text>
      {rev === 0 && begun && <Shimmer style={s.small}>{D.making}</Shimmer>}
      {rev > 0 && session && <View style={d.full}><DialogButton title={D.large} variant="ghost" size="sm" Icon={Expand} onPress={() => ((before.current = done()), setFull(true))} /></View>}
    </View>
  );
  if (!ask) {
    return (
      <View style={d.reply}>
        {head}
        {shown}
      </View>
    );
  }

  const now = filled?.rev === rev ? filled : undefined;
  const submit = () => {
    if (!able || !now) return;
    if (!now.valid) {
      setMissing(true);
      return tell(page.current, { type: "check" });
    }
    const id = newId();
    send?.({ id, kind: "answered", values: now.values, args: drawAnswerArgs(able, drawing, now.values, id) });
  };
  const skip = () => {
    const id = newId();
    if (able) send?.({ id, kind: "skipped", args: drawSkipArgs(able, drawing, id) });
  };
  let foot: ReactNode = null;
  if (able && rev > 0) {
    foot = (
      <View style={d.foot}>
        <DialogButton title={ask} size="card" disabled={!now} onPress={submit} />
        <DialogButton title={D.skip} variant="ghost" size="card" onPress={skip} />
      </View>
    );
  } else if (!able && !item.inherited) foot = <Text style={s.small}>{D.reconnect}</Text>;
  return (
    <Card style={{ width: "100%" }}>
      <View style={d.box}>
        {head}
        {shown}
        <ErrorLine error={missing ? D.required : null} />
        {foot}
      </View>
    </Card>
  );
}

const d = StyleSheet.create({
  reply: { paddingBottom: space(1.5), gap: space(2) },
  // As high as a finger needs for its button, which so stays off the page's own.
  head: { flexDirection: "row", alignItems: "center", gap: space(4), minHeight: touch },
  // Its touch capsule reaches past the page's edge, so its words line up with it.
  full: { marginEnd: -space(2.5) },
  title: { ...text.base, flex: 1, fontWeight: fontWeight.medium, color: color.foreground },
  failed: { flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", columnGap: space(2) },
  box: { padding: space(4), paddingTop: space(2), gap: space(2) },
  foot: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(2.5) },
});
