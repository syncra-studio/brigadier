// What the Cards page's entries share: their shape, a chat of their own, and its rows drawn by the thread's own row component.
import { type ComponentType, type ReactNode, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import type { PendingApproval, PendingQuestion } from "../../../shared/cards";
import type { Row } from "../../../shared/rows";
import { useDecisions, SessionApprovals, SessionQuestions, withAnswers } from "../session/decisions";
import { daemonRun } from "../session/composer";
import { Button } from "../components/button";
import { openThread } from "../daemon";
import { useDaemonStatus } from "../daemon-hooks";
import { putThread, useRun } from "./demo-daemon";
import type { Item, Session, Turn } from "./item";
import { lineMaker, toggleLine, withSetup } from "./lines";
import { LineRow } from "./rows";
import type { Source } from "./thread";

export type Shown = { state: string; go: (state: string) => void; /** Its own chat, new on each Reset. */ id: string };
export type Entry = {
  name: string;
  /** When it appears in real use, and what makes it go away. */
  when: string;
  /** What the switcher offers, the first shown first; none: it has one. */
  states?: readonly (readonly [value: string, label: string])[];
  /** Its chat's row beyond an idle chat's. */
  row?: Partial<Row> | ((state: string) => Partial<Row>);
  /** Drawn at the page's width, not the chat's. */
  wide?: boolean;
  Show: ComponentType<Shown>;
};
export type Group = { id: string; name: string; entries: Entry[] };

export const NOW = Date.now();
const NONE: ReadonlySet<string> = new Set();

export type Store = Omit<Source, "get"> & { get(): Session; set(next: (was: Session) => Session): void };
/** A chat on fake data an entry can change. */
export function useChat(id: string, items: readonly Partial<Item>[], turn: Partial<Turn> = {}, more: Partial<Session> = {}): Store {
  const [store] = useState((): Store => {
    let now: Session = {
      id,
      title: "Tide tables",
      turns: [{ id: `${id}:turn`, status: "running", startedAt: Date.now() - 42_000, endedAt: null, backend: "agent-a", ...turn }],
      items: items.map((item, at) => ({ id: `${id}:${at}`, turnId: `${id}:turn`, n: at + 1, ...item }) as Item),
      ...more,
    };
    const heard = new Set<() => void>();
    return {
      subscribe: (listener) => (heard.add(listener), () => void heard.delete(listener)),
      get: () => now,
      set: (next) => {
        now = next(now);
        for (const each of heard) each();
      },
    };
  });
  return store;
}
/** The chat with its item `at` changed. */
export const changed = (at: number, facts: object) => (was: Session): Session => ({ ...was, items: was.items.map((item, i) => (i === at ? ({ ...item, ...facts } as Item) : item)) });
/** The chat with its turn changed. */
export const turned = (facts: Partial<Turn>) => (was: Session): Session => ({ ...was, turns: was.turns.map((turn) => ({ ...turn, ...facts })) });

/** A chat's rows, as the thread draws them. */
export function Rows({ source }: { source: Source }) {
  const session = useSyncExternalStore(source.subscribe, source.get);
  const [open, setOpen] = useState(NONE);
  const make = useMemo(lineMaker, []);
  const turns = useMemo(() => new Map(session?.turns.map((turn) => [turn.id, turn])), [session?.turns]);
  const work = useMemo(() => new Map(session?.work?.map((each) => [each.turnId, each])), [session?.work]);
  if (!session) return null;
  const lines = withSetup(make(session.items, turns, work, open), session.id, session.setup, open);
  // The rows' own margins are taken back, which with no row would pull up what comes next.
  if (!lines.length) return null;
  return (
    <div className="-mx-4 -mt-8">
      {lines.map((line) => (
        <LineRow key={line.id} {...line} onToggle={(key) => setOpen((was) => toggleLine(was, key, lines))} />
      ))}
    </div>
  );
}
/** One row, or a few, that only show. */
export function Still({ id, items, turn, more }: { id: string; items: readonly Partial<Item>[]; turn?: Partial<Turn>; more?: Partial<Session> }) {
  return <Rows source={useChat(id, items, { status: "done", endedAt: Date.now(), ...turn }, more)} />;
}

/** What waits on the user, as a chat shows it, answered the way the app does: the card goes at once and its row says how. `refuse`: the answer can't be sent. */
export function Asked({ id, approval, question, refuse }: { id: string; approval?: PendingApproval; question?: PendingQuestion; refuse?: string }) {
  const request = (approval ?? question)!;
  const row = approval ? { kind: "approval" as const, request: approval, decision: null } : { kind: "question" as const, question: question!.items[0]!.text, options: [], answer: null, request: question };
  const store = useChat(id, [row], { waitingSince: Date.now() }, approval ? { approvals: [approval] } : { questions: [question!] });
  const [source] = useState(() => withAnswers(store));
  useRun(`answer ${id} ${request.id}`, (args) => {
    if (refuse) return { ok: false, error: refuse };
    const answers = args[3] === "--answers" ? (JSON.parse(args[4]!) as (string | { parts: string[] } | null)[]).map((each) => (each && typeof each !== "string" ? each.parts.join("") : each)) : [];
    const said = approval ? { decision: args[3] === "deny" ? "denied" : "approved" } : { answer: answers.filter(Boolean).join("\n"), answers };
    store.set((was) => ({ ...changed(0, said)(was), approvals: [], questions: [] }));
    return { result: "delivered" };
  });
  const waiting = useDecisions(id, source);
  const open = useRef<PendingQuestion>(null);
  return (
    <div className="flex flex-col gap-4">
      <Rows source={source} />
      <SessionQuestions id={id} run={daemonRun} waiting={waiting} open={open} backend="agent-a" images />
      <SessionApprovals id={id} run={daemonRun} waiting={waiting} onEsc={() => false} />
    </div>
  );
}

/** Runs once as the entry shows, and again when `state` changes. */
export function useStart(run: () => void | (() => void), state = ""): void {
  useEffect(run, [state]);
}

/** The chat open in the app, as what reads the open one alone needs: the last entry to ask has it. */
export function useOpened(id: string, session: Partial<Session> | null): void {
  const { daemon } = useDaemonStatus();
  useStart(() => {
    if (!daemon) return;
    if (session) putThread(id, { id, title: "Tide tables", turns: [{ id: `${id}:turn`, status: "running", startedAt: NOW, endedAt: null }], items: [], ...session });
    openThread(id);
  }, String(daemon));
}

/** A picture to look at, drawn in the app's own colours: a page with a heading and `bars` bars. */
export function picture(bars: number, width = 640, height = 400): string {
  const canvas = Object.assign(document.createElement("canvas"), { width, height });
  const draw = canvas.getContext("2d")!;
  const probe = document.body.appendChild(document.createElement("span"));
  const ink = (className: string) => ((probe.className = className), getComputedStyle(probe).color);
  const [page, words, mark] = [ink("text-background"), ink("text-muted-foreground"), ink("text-primary")];
  probe.remove();
  draw.fillStyle = page;
  draw.fillRect(0, 0, width, height);
  draw.fillStyle = words;
  draw.fillRect(width * 0.08, height * 0.1, width * 0.4, height * 0.06);
  draw.fillStyle = mark;
  for (let at = 0; at < bars; at++) {
    const tall = height * (0.2 + 0.4 * Math.abs(Math.sin(at + bars)));
    draw.fillRect(width * (0.08 + (at * 0.84) / bars), height * 0.9 - tall, (width * 0.6) / bars, tall);
  }
  return canvas.toDataURL("image/png");
}

/** A small column the app keeps this narrow. */
export const Narrow = ({ children }: { children: ReactNode }) => <div className="w-full max-w-88">{children}</div>;

/** What opens a dialog in the app, as one button: `children` is the real dialog. */
export function Opens({ label, children }: { label: string; children: (open: boolean, setOpen: (open: boolean) => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Press label={label} go={() => setOpen(true)} />
      {children(open, setOpen)}
    </>
  );
}
export const Press = ({ label, go }: { label: string; go: () => void }) => (
  <Button variant="outline" className="w-fit" onClick={go}>
    {label}
  </Button>
);
