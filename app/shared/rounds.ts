// A round of designs as it stands, for both apps: what is done to each design now, and what there is of it to look at.
// All of it is read off the board, so a chat's cards, the Mockups tab and their marks never differ.
import { buildOf, features } from "./board";
import { type Board, type BoardAgent, type BoardFrame, designOf, directionsOf, drawingStep, isDraft, isDrawn, lastRound, roundOf, roundsOf, stateOf, STEPS } from "./mockup";
import type { DrawingStep } from "./rows";
import { onHand, type Worker } from "./workers";

/** `next`: its name is still being thought of. `passed`: another of its round is the one built. */
export type DesignIs = "next" | "queued" | "drawing" | "changing" | "improving" | "ready" | "stopped" | "failed" | "building" | "built" | "passed";
/** `step`: what is done to it, as its worker's row says it. `at`: since when. `held`: why that stands still. `from`: the design whose look stands in till its own is there. `later`: the round that took it further. */
export type RoundDesign = { frame: BoardFrame; is: DesignIs; step?: DrawingStep; at?: number; held?: string; from?: BoardFrame; later?: number };

/** Whether a design has its own look to show, its first draft too. */
export const hasLook = (frame: BoardFrame) => frame.state === "ready" || !!frame.good;
/** The rounds worth turning to: not an older one that ended with nothing to see. */
export const roundsShown = (board: Board | null | undefined) => roundsOf(board).filter((round) => round === lastRound(board) || isDrawn(board, round) || directionsOf(board, round).some(hasLook));
/** A round's heading: its set's title, then quietly the round, once there are more, and how one with nothing to see `ended`. `label`: what's read out. */
export function roundHead(board: Board, round: number): { title: string; rest: string; ended: string; label: string } {
  const ended = roundsShown(board).includes(round) ? "" : directionsOf(board, round).some((frame) => stateOf(board, frame) === "failed") ? "Failed" : "Stopped";
  const [title, ...rest] = [board.title, (!board.title || lastRound(board) > 1) && `Round ${round}`, ended].filter(Boolean) as [string, ...string[]];
  return { title, rest: rest.join(" · "), ended, label: [board.title, `round ${round}`].filter(Boolean).join(", ") };
}
/** What is done to a design now, in the words its worker's row has; none where nothing is. */
export const doing = ({ is, step }: RoundDesign) => (is === "building" ? "Building" : step && (step.kind === "reading" || !step.name ? drawingStep(step) : STEPS[step.kind]));
/** What a design is called: one with no name yet goes by its set, or, of several, by what is going on. */
export const nameOf = (board: Board, design: RoundDesign) => design.frame.name || (design.is === "next" && doing(design)) || board.title || `Round ${roundOf(design.frame)}`;
/** Whether it is done, to use and to build. */
export const isDone = ({ is }: RoundDesign) => is === "ready" || is === "building" || is === "built" || is === "passed";
/** Whether it can be commented on: once its round ends, as its next look would leave a comment at the wrong spot. */
export const takesComments = (board: Board, design: RoundDesign) => isDone(design) && !isDraft(board, design.frame.id);
/** Its picture for a card in the chat: the whole one where it has no small one. */
export const stillOf = (frame: BoardFrame) => frame.small || frame.shot || "";
/** Who draws the board's designs now. */
export const drawerOf = (board: Board | null | undefined): BoardAgent | undefined => board?.agents.find((agent) => agent.role === "designer" && (agent.state === "working" || agent.state === "waiting"));

/** The designs of a round. `step` is what their worker is at: with none, it's at the first still to come. `held`: why it stands still. */
export function roundDesigns(board: Board, round: number, step?: DrawingStep | null, held?: string): RoundDesign[] {
  const frames = directionsOf(board, round);
  const shown = roundsShown(board);
  const named = frames.some(({ name }) => name);
  const open = frames.filter(({ state }) => state === "drawing");
  const now = open.find(({ name }) => name && name === step?.name) ?? open.find((frame) => !hasLook(frame));
  // One starts as the one before it is there.
  const at = Math.max(board.rounds?.find((each) => each.round === round)?.at ?? 0, ...frames.filter((frame) => frame !== now && hasLook(frame)).map((frame) => frame.at));
  const picked = frames.find(({ id }) => id === board.picked);
  const build = picked && buildOf(board, designOf(picked));
  const built = build?.says === "Built" ? "built" : build?.says === "Building" || build?.says === "Waiting" ? "building" : undefined;
  return frames.map((frame): RoundDesign => {
    const from = board.frames.find(({ id }) => id === frame.from);
    const later = board.frames.find((each) => each.from === frame.id && each.kind === "direction" && roundOf(each) > round && shown.includes(roundOf(each)))?.round;
    const its = { frame, from, later };
    const state = stateOf(board, frame);
    if (state === "stopped" || state === "failed") return { ...its, is: state };
    if (frame.state === "drawing" && !named) return { ...its, is: "next", step: step ?? { kind: "drawing", name: null }, at, held };
    if (frame === now) {
      const is = hasLook(frame) ? "improving" : from ? "changing" : "drawing";
      return { ...its, is, step: { kind: step && (!step.name || step.name === frame.name) ? step.kind : is, name: frame.name }, at, held };
    }
    if (!hasLook(frame)) return { ...its, is: "queued" };
    if (!built) return { ...its, is: "ready" };
    return frame === picked ? { ...its, is: built, at: build?.frame?.at, held: build?.words } : { ...its, is: "passed" };
  });
}

/** What there is to say of a board where its cards are out of view: what is made now, or what came of it, till that was looked at. */
export type News = { round: number; now: "building" | "drawing" | "ready" | "stopped" | "failed" };
export function newsOf(board: Board): News | null {
  const picked = board.frames.find(({ id }) => id === board.picked);
  const says = picked && buildOf(board, designOf(picked)).says;
  if (picked && (says === "Building" || says === "Waiting")) return { round: roundOf(picked), now: "building" };
  const round = lastRound(board);
  if (isDrawn(board, round)) return { round, now: "drawing" };
  // What ended last is a build, also one stopped before it showed anything: its designs were seen.
  const built = board.frames.findLast(({ kind }) => kind === "built");
  const chosen = built ? directionsOf(board, round).every(({ at }) => at <= built.at) : !!picked && roundOf(picked) === round;
  if (!board.unseen || chosen) return null;
  const state = board.rounds?.find((each) => each.round === round)?.state;
  return { round, now: state === "stopped" || state === "failed" ? state : "ready" };
}
/** Whether it is being made now. */
export const works = ({ now }: News) => now === "drawing" || now === "building";
/** Each of a chat's sets with its news, what's made now first. None where a worker's own row in the chat's live work says it already. */
export function newsOfAll(board: Board | null | undefined, workers: readonly Worker[]): { board: Board; news: News | null }[] {
  const all = features(board).map((board) => {
    const news = newsOf(board);
    const said = news && works(news) && board.agents.some(({ id, role }) => role === (news.now === "building" ? "builder" : "designer") && workers.some((worker) => worker.id === id && onHand(worker)));
    return { board, news: said ? null : news };
  });
  const made = all.filter(({ news }) => news && works(news));
  return [...made, ...all.filter((each) => !made.includes(each))];
}
/** News in words, with its set as its cards' heading says it: `title` is cut where there's no room, `rest` never is. `several`: the chat has other sets. */
export function newsWords(board: Board, { round, now }: News, designs: readonly RoundDesign[], several: boolean): { title: string; rest: string } {
  const head = roundHead(board, round);
  const and = (words = "") => [head.rest && `· ${head.rest}`, words].filter(Boolean).join(" ");
  switch (now) {
    case "building": {
      const name = board.frames.find(({ id }) => id === board.picked)?.name;
      return { title: `Building ${[name, (several || !name) && head.title].filter(Boolean).join(" · ")}`, rest: "" };
    }
    case "drawing":
      return { title: `Drawing ${head.title}`, rest: and() };
    case "ready":
      return { title: head.title, rest: and(designs.length === 1 ? "is ready" : `· ${designs.length} designs ready`) };
    case "stopped":
      return { title: head.title, rest: and("was stopped") };
    case "failed":
      return { title: head.title, rest: and("couldn’t be drawn") };
  }
}
