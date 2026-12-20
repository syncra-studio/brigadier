// A session's Mockups board, read only, from its thread's cards or its tab: each frame's picture to swipe between,
// its agents, its pins and its minichat. The phone's link carries none of the board's asks yet, so changing it stays
// on the computer; no live canvas, cursors or element picking here.
import { useState, useSyncExternalStore } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { agentOf, agentState, FRAME_STATE, frameName, frameTag, header, pinState } from "../../../app/shared/board";
import type { Board, BoardLine } from "../../../app/shared/mockup";
import { TAB_NAMES } from "../../../app/shared/tabs";
import Link from "../../modules/link";
import { Spinning } from "../Loader";
import { shownStream } from "../link";
import { lists, thread } from "../mac/mac";
import { color, fontWeight, radius, space, text } from "../theme";
import { type Picture, ThreadImage } from "../thread/Image";
import { groupColor, pictureOf } from "../thread/rows/board";
import { Card, group } from "./group";
import { Line, Sheet, st } from "./Sheet";

const RECONNECTING = "Reconnecting to your computer…";

function Frames({ board }: { board: Board }) {
  const [width, setWidth] = useState(0);
  // The built page first once there is one: it's what the review is about.
  const start = Math.max(0, board.frames.findIndex((f) => f.kind === "built"));
  const [at, setAt] = useState(start);
  const pictures = board.frames.map(pictureOf);
  const set = pictures.filter((p): p is Picture => p !== null);
  return (
    <View onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      {width > 0 && (
        <ScrollView horizontal pagingEnabled contentOffset={{ x: start * width, y: 0 }} showsHorizontalScrollIndicator={false} onMomentumScrollEnd={(e) => setAt(Math.round(e.nativeEvent.contentOffset.x / width))}>
          {board.frames.map((f, i) => {
            const picture = pictures[i];
            const step = f.state === "drawing" ? [f.step, f.of ? `${f.drawn} of ${f.of}` : ""].filter(Boolean).join(", ") : "";
            return (
              <View key={f.id} style={{ width, gap: space(2) }}>
                {picture ? (
                  <ThreadImage {...picture} set={set} style={s.shot} />
                ) : (
                  <View style={[s.shot, s.stage]}>{f.state === "drawing" ? <Spinning words={`Drawing ${f.name}`} /> : <Text style={st.note}>{FRAME_STATE[f.state]}</Text>}</View>
                )}
                <View style={s.meta}>
                  <Text style={st.heading} numberOfLines={1}>{f.name}</Text>
                  <Text style={st.note} numberOfLines={2}>{[frameTag(f), FRAME_STATE[f.state], step].filter(Boolean).join(" · ")}</Text>
                </View>
              </View>
            );
          })}
        </ScrollView>
      )}
      {board.frames.length > 1 && <Text style={[st.note, s.page]}>{`${Math.min(at, board.frames.length - 1) + 1} of ${board.frames.length}`}</Text>}
    </View>
  );
}

function ChatLine({ board, line }: { board: Board; line: BoardLine }) {
  const agent = board.agents.find((a) => a.id === line.who);
  return (
    <Line icon={<View style={[s.dot, { backgroundColor: line.who === "you" ? color.foreground : groupColor(agent?.color) }]} />} end={line.queued ? <Text style={st.note}>Queued</Text> : undefined}>
      <Text style={st.body}>
        <Text style={s.who}>{line.who === "you" ? "You" : (agent?.name ?? line.who)}  </Text>
        {line.parts.map((part, i) => (typeof part === "string" ? part : <Text key={i} style={s.chip}>{` ${part.name} `}</Text>))}
      </Text>
    </Line>
  );
}

/** The board's sheet; it says when the board is loading, gone, failed to load or out of reach. */
export function BoardSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const open = useSyncExternalStore(thread.subscribe, () => (thread.get()?.id === id ? thread.get() : null));
  const conn = useSyncExternalStore(lists.subscribe, () => (lists.get().ready ? shownStream() : -1));
  // A sample screen draws as if connected, unless it's an offline one.
  const connected = conn >= 0 || (!!Link.screen && !Link.screen.endsWith("-offline"));
  const board = open?.session?.board ?? null;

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

  const [title, count] = header(board);
  return (
    <Sheet title={title} description={connected ? count || undefined : RECONNECTING} onClose={onClose}>
      <Frames board={board} />
      <Card>
        {board.agents.map((agent) => (
          <Line key={agent.id} icon={<View style={[s.dot, { backgroundColor: groupColor(agent.color) }]} />} end={agentState(agent) ? <Text style={st.note}>{agentState(agent)}</Text> : <Spinning size="small" />}>
            <View style={s.fill}>
              <Text style={st.lineText} numberOfLines={1}>{agent.name}  <Text style={st.note}>{`${frameName(board, agent.frame)} · ${agent.model}`}</Text></Text>
              <Text style={agent.state === "failed" ? st.error : st.note} numberOfLines={2}>{agent.line || "Waiting"}</Text>
            </View>
          </Line>
        ))}
      </Card>
      {board.pins.length > 0 && <Text style={group.heading}>Pins</Text>}
      {board.pins.length > 0 && (
        <Card>
          {board.pins.map((p) => (
            <Line key={p.n} icon={<View style={[s.pin, { backgroundColor: p.kind === "finding" ? groupColor(agentOf(board, p.frame)?.color) : color.mockupPin }]}><Text style={s.pinN}>{p.n}</Text></View>} end={<Text style={st.note}>{pinState(p) ?? "Open"}</Text>}>
              <View style={s.fill}>
                <Text style={st.body}>{p.text}</Text>
                <Text style={st.note} numberOfLines={1}>{[frameName(board, p.frame), p.el?.name].filter(Boolean).join(" · ")}</Text>
              </View>
            </Line>
          ))}
        </Card>
      )}
      {board.chat.length > 0 && <Text style={group.heading}>Chat</Text>}
      {board.chat.length > 0 && <Card>{board.chat.map((line) => <ChatLine key={line.id} board={board} line={line} />)}</Card>}
      <Text style={[st.note, s.center]}>Read only on iPhone. Message, build, fix and ship on your computer.</Text>
    </Sheet>
  );
}

const s = StyleSheet.create({
  shot: { width: "100%", aspectRatio: 16 / 10, borderRadius: radius.control },
  stage: { alignItems: "center", justifyContent: "center", backgroundColor: color.mockupStage },
  meta: { paddingHorizontal: space(1), gap: 2 },
  page: { textAlign: "center", marginTop: space(2) },
  dot: { width: 8, height: 8, borderRadius: 4 },
  who: { fontWeight: fontWeight.semibold },
  chip: { ...text.sm, color: color.link, backgroundColor: color.fill },
  pin: { width: 22, height: 22, borderRadius: 11, alignItems: "center", justifyContent: "center" },
  pinN: { ...text.xs, fontWeight: fontWeight.semibold, color: color.background },
  fill: { flex: 1 },
  center: { textAlign: "center" },
});
