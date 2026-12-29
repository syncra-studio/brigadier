// A session's Mockups board, from its thread's cards or its tab: one round's designs side by side to swipe between, live,
// what to do with the one shown in a bar at the foot, a thumb away. Its chat is the thread itself; no canvas or
// cursors here.
import { type ContextType, type ReactNode, useCallback, useContext, useEffect, useState, useSyncExternalStore } from "react";
import { Keyboard, Text } from "react-native";
import { featureId, features, statusWords } from "../../../app/shared/board";
import { boardStatus, isDrawn, lastRound } from "../../../app/shared/mockup";
import { roundsShown } from "../../../app/shared/rounds";
import { TAB_NAMES } from "../../../app/shared/tabs";
import { Check } from "../../../app/ui/src/icons";
import { Reveal, Segmented, Select } from "../kit";
import { Spinning } from "../Loader";
import { thread } from "../mac/mac";
import { color, space } from "../theme";
import { act, show, useConnected } from "../thread/design";
import { DesignBar, type DesignMode, Designs } from "../thread/DesignCard";
import { setKey, useRoundDesigns } from "../thread/rows/board";
import { useThreadSession } from "../thread/session-context";
import { Card } from "./group";
import { Line, Sheet, SheetScroll, st } from "./Sheet";

const RECONNECTING = "Reconnecting to your computer…";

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
  // Commenting on or playing one of a round's designs: over with that round.
  const [doing, setDoing] = useState<{ set: string; mode: DesignMode } | null>(null);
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
  const set = (each: number) => setKey(id, featureId(board), each);

  const key = set(round);
  const mode = doing?.set === key ? doing.mode : null;
  const onMode = (next: DesignMode) => setDoing(next && { set: key, mode: next });
  const status = boardStatus(board);
  const why = status.phase === "stopped" && status.failed ? board.agents.findLast((agent) => agent.state === "failed")?.line : undefined;

  return (
    <Sheet pin footer={designs.length > 0 && <DesignBar board={board} designs={designs} set={key} mode={mode} onMode={onMode} />} title={board.title || TAB_NAMES.mockups} description={connected ? statusWords(status) : RECONNECTING} onClose={onClose}>
      {why ? <Text style={[st.error, { textAlign: "center" }]}>{why}</Text> : null}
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
      {round === going && !designs.length && <Spinning words={`Drawing round ${round}`} />}
      {designs.length > 0 && (
        <Revealing key={key}>
          <Designs board={board} round={round} designs={designs} set={key} mode={mode} onMode={onMode} onRound={(next, frame) => (show(set(next), frame), toRound(next))} />
        </Revealing>
      )}
    </Sheet>
  );
}
