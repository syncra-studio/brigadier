// A session's Mockups board, from its thread's cards or its tab: one round's designs side by side to swipe between, live,
// with their controls; then what's built as a picture, its agents and its pins. Its chat is the thread itself; no canvas
// or cursors here.
import { type ContextType, type ReactNode, useCallback, useContext, useEffect, useState, useSyncExternalStore } from "react";
import { Keyboard, StyleSheet, Text, View } from "react-native";
import { agentState, featureId, features, FRAME_STATE, frameName, frameWork, frameWords, pinState, statusWords } from "../../../app/shared/board";
import { boardStatus, type Board, type BoardFrame, isDrawn, lastRound } from "../../../app/shared/mockup";
import { roundsShown } from "../../../app/shared/rounds";
import { TAB_NAMES } from "../../../app/shared/tabs";
import { Check } from "../../../app/ui/src/icons";
import { Reveal, Segmented, Select } from "../kit";
import { Spinning } from "../Loader";
import { thread } from "../mac/mac";
import { color, fontWeight, radius, space, text } from "../theme";
import { ThreadImage } from "../thread/Image";
import { act, show, useConnected } from "../thread/design";
import { Designs } from "../thread/DesignCard";
import { pictureOf } from "../thread/LiveDesign";
import { groupColor, setKey, useRoundDesigns } from "../thread/rows/board";
import { useThreadSession } from "../thread/session-context";
import { Card, group } from "./group";
import { Line, Sheet, SheetScroll, st } from "./Sheet";

const RECONNECTING = "Reconnecting to your computer…";

/** The app as built from the design picked. */
function Built({ board, frame }: { board: Board; frame: BoardFrame }) {
  const picture = pictureOf(frame);
  const words = frameWords(board, frame) || FRAME_STATE[frame.state];
  return (
    <View style={s.built}>
      {picture ? (
        <ThreadImage {...picture} style={[s.shot, frame.state === "drawing" && s.changing]} />
      ) : (
        <View style={[s.shot, s.stage]}>{frameWork(board, frame) === "working" ? <Spinning words={words} /> : <Text style={st.note}>{words}</Text>}</View>
      )}
      <View style={s.meta}>
        <Text style={st.heading} numberOfLines={1}>{frame.name}</Text>
        <Text style={st.note} numberOfLines={2}>{[words, frame.state === "drawing" && frame.of ? `${frame.drawn} of ${frame.of}` : ""].filter(Boolean).join(" · ")}</Text>
      </View>
    </View>
  );
}

/** The sheet's own `Reveal`: a comment's spot comes up over the keyboard with its field, where iOS brings up the field alone. */
function Revealing({ children }: { children: ReactNode }) {
  const scroll = useContext(SheetScroll);
  const reveal = useCallback<NonNullable<ContextType<typeof Reveal>>>((field) => void setTimeout(() => {
    const view = scroll?.current;
    view?.measureInWindow((_x, top, _w, tall) => view.getInnerViewRef()?.measureInWindow((_ix, start) => field.measureInWindow((_fx, y, _fw, h) => {
      const room = tall - (Keyboard.metrics()?.height ?? 0) - space(4);
      if (y + h - top > room) view.scrollTo({ y: y + h - start - room, animated: true });
    })));
  }, 350), [scroll]);
  return <Reveal value={reveal}>{children}</Reveal>;
}

/** The board's sheet, at `feature` or the one being worked on, and at `round` or the newest, with a list to switch between several; it says when the board is loading, gone, failed to load or out of reach. */
export function BoardSheet({ id, feature, round: at, onClose }: { id: string; feature?: number; round?: number; onClose: () => void }) {
  const open = useSyncExternalStore(thread.subscribe, () => (thread.get()?.id === id ? thread.get() : null));
  const { mac } = useThreadSession();
  const connected = useConnected();
  const [shown, setShown] = useState(feature);
  // An older round the user chose, else the newest.
  const [older, setOlder] = useState(at);
  const all = features(open?.session?.board);
  const board = all.find((each) => featureId(each) === shown) ?? open?.session?.board ?? null;
  const rounds = roundsShown(board), last = lastRound(board);
  const round = older && rounds.includes(older) ? older : last;
  const designs = useRoundDesigns(board, round);
  // Held or paused, its designer draws nothing now.
  const going = rounds.find((each) => isDrawn(board, each));
  const held = useRoundDesigns(board, going ?? last).some((each) => each.held);
  // Its work ended since it was last looked at: now it has been.
  const unseen = board?.unseen && connected ? featureId(board) : null;
  useEffect(() => void (unseen !== null && act(mac, id, { verb: "seen", feature: unseen })), [mac, id, unseen]);

  if (!board) {
    const loading = !open || open.status === "loading";
    const failed = open?.status === "error" || open?.status === "missing";
    const words = loading ? (connected ? undefined : RECONNECTING) : failed ? "Couldn't load the board. Try again when your computer is back." : "No board yet. When an agent draws mockups in this chat, they show here.";
    return (
      <Sheet title={TAB_NAMES.mockups} description={words} onClose={onClose}>
        {loading && <Spinning words="Loading the board" />}
      </Sheet>
    );
  }

  const drawing = held ? undefined : going;
  const toRound = (next: number) => setOlder(next === last ? undefined : next);
  const pick = { label: "Round", value: String(round), options: rounds.map((each) => ({ value: String(each), label: `Round ${each}`, busy: each === drawing ? "Being drawn" : undefined })), onChange: (next: string) => toRound(Number(next)) };
  const built = board.frames.findLast((frame) => frame.kind === "built");
  const set = (each: number) => setKey(id, featureId(board), each);

  const agents = (
    <Card>
      {board.agents.map((agent) => {
        const frame = frameName(board, agent.frame);
        const detail = [frame !== agent.name ? frame : "", agent.model].filter(Boolean).join(" · ");
        return (
          <Line key={agent.id} icon={<View style={[s.dot, { backgroundColor: groupColor(agent.color) }]} />} end={agentState(agent) ? <Text style={st.note}>{agentState(agent)}</Text> : <Spinning size="small" />}>
            <View>
              <Text style={st.lineText} numberOfLines={1}>
                {agent.name}
                {detail ? (
                  <>
                    {"  "}
                    <Text style={st.note}>{detail}</Text>
                  </>
                ) : null}
              </Text>
              <Text style={agent.state === "failed" ? st.error : st.note} numberOfLines={2}>{agent.line || "Waiting"}</Text>
            </View>
          </Line>
        );
      })}
    </Card>
  );
  // In sight under a design of any height: what to know of comments, and its agent; several scroll with the rest.
  const foot = (
    <View style={s.foot}>
      {board.agents.length === 1 && agents}
      <Text style={[st.note, s.center]}>Comments wait over the message field in the chat, till you send them.</Text>
    </View>
  );

  return (
    <Sheet pin footer={foot} title={board.title || TAB_NAMES.mockups} description={connected ? statusWords(boardStatus(board)) : RECONNECTING} onClose={onClose}>
      {all.length > 1 && (
        <Card>
          {all.map((each) => (
            <Line key={featureId(each)} label={each.title} onPress={() => (setShown(featureId(each)), each !== board && setOlder(undefined))} icon={each === board && <Check width={16} height={16} color={color.foreground} />} end={<Text style={st.note}>{statusWords(boardStatus(each))}</Text>}>
              <Text style={st.lineText} numberOfLines={1}>{each.title}</Text>
            </Line>
          ))}
        </Card>
      )}
      {rounds.length > 4 ? <Select {...pick} /> : rounds.length > 1 ? <Segmented {...pick} /> : null}
      {built && <Built board={board} frame={built} />}
      {round === going && !designs.length && <Spinning words={`Drawing round ${round}`} />}
      {designs.length > 0 && (
        <Revealing key={set(round)}>
          <Designs board={board} round={round} designs={designs} set={set(round)} onRound={(next, frame) => (show(set(next), frame), toRound(next))} />
        </Revealing>
      )}
      {board.agents.length > 1 && agents}
      {board.pins.length > 0 && <Text style={group.heading}>Pins</Text>}
      {board.pins.length > 0 && (
        <Card>
          {board.pins.map((p) => (
            <Line key={p.n} icon={<View style={[s.pin, { backgroundColor: color.mockupPin }]}><Text style={s.pinN}>{p.n}</Text></View>} end={<Text style={st.note}>{pinState(p)}</Text>}>
              <View style={s.fill}>
                <Text style={st.body}>{p.text}</Text>
                <Text style={st.note} numberOfLines={1}>{[frameName(board, p.frame), p.el?.selector && p.el.name].filter(Boolean).join(" · ")}</Text>
              </View>
            </Line>
          ))}
        </Card>
      )}
    </Sheet>
  );
}

const s = StyleSheet.create({
  shot: { width: "100%", aspectRatio: 16 / 10, borderRadius: radius.control },
  changing: { opacity: 0.45 },
  stage: { alignItems: "center", justifyContent: "center", backgroundColor: color.card },
  meta: { paddingHorizontal: space(1), gap: 2 },
  built: { gap: space(2) },
  dot: { width: 8, height: 8, borderRadius: 4 },
  pin: { width: 22, height: 22, borderRadius: 11, alignItems: "center", justifyContent: "center" },
  pinN: { ...text.xs, fontWeight: fontWeight.semibold, color: color.background },
  fill: { flex: 1 },
  foot: { gap: space(3) },
  center: { textAlign: "center" },
});
