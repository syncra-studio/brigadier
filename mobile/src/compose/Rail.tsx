// The composer rail's items in the desktop's order (session/composer.tsx): Live work, the night, Before you go, the
// notices, the queue, then Start night once the turn's questions are asked; the question and the approval waiting take
// the composer card's place, so nothing covers them [D104 D109 D133]; one the user hid waits as a bar at the rail's end.
import type { ReactNode } from "react";
import { useWindowDimensions } from "react-native";
import { useKeyboardState } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { NIGHT_WORDS } from "../../../app/shared/session/composer";
import type { PendingApproval, PendingQuestion } from "../../../app/shared/cards";
import { type Night, NightReady, OvernightStrip, StartNight } from "../powers/Overnight";
import { CardSurface, useWaiting } from "../thread/Cards";
import { LiveWork, NoticeRow, useLiveWork, useNotices } from "./Live";

type Waits = { approvals?: PendingApproval[]; questions?: PendingQuestion[] } | null | undefined;

/**
 * `queue`: the queue card, when it has anything; `asked`, whether the turn's last questions were asked. `cards`: the
 * question and the approval waiting, each on its card, for the composer card's place; `cap`, the column's most height
 * then, so a card never runs under the bar or the keyboard: past the room between them it scrolls inside [D133].
 */
export function useRail({ id, session, night, connected, asked, queue }: { id: string; session: Waits; night: Night; connected: boolean; asked: boolean; queue: ReactNode }) {
  const { question, approval, bars, asking } = useWaiting(id, session?.approvals, session?.questions);
  const workers = useLiveWork(id);
  const notices = useNotices(id, connected);
  const rail = [
    workers.length > 0 ? <LiveWork key="workers" id={id} workers={workers} /> : null,
    night.now?.state === "night" ? <OvernightStrip key="night" night={night} connected={connected} /> : null,
    night.now?.state === "ready" ? <NightReady key="ready" night={night} connected={connected} /> : null,
    ...notices.map((notice) => <NoticeRow key={notice.id} notice={notice} />),
    queue,
    night.now?.state === "asking" && asked && asking ? <StartNight key="start" label={NIGHT_WORDS.startNow} night={night} connected={connected} /> : null,
    ...bars,
  ].filter(Boolean);
  const { height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const kbVisible = useKeyboardState((now) => now.isVisible);
  // The keyboard lifts the composer by its height less Thread's useLift; the bar is Thread's 52 under the inset.
  const keyboard = useKeyboardState((now) => (now.isVisible ? now.height - Math.max(0, insets.bottom - 8) : 0));
  const available = Math.max(200, height - insets.top - 52 - keyboard - 12);
  const cardCap = kbVisible ? available : Math.min(available, Math.round(height * 0.72));
  const entries: [string, ReactNode][] = [
    ...(question ? [["question", question] as [string, ReactNode]] : []),
    ...(approval ? [["approval", approval] as [string, ReactNode]] : []),
  ];
  const perCard = entries.length > 1 ? Math.max(170, Math.floor((cardCap - 8) / entries.length)) : cardCap;
  const cards = entries.length > 0 ? entries.map(([key, card]) => <CardSurface key={key} maxHeight={perCard}>{card}</CardSurface>) : null;
  return { rail, cards, cap: cards ? { maxHeight: available } : undefined };
}
