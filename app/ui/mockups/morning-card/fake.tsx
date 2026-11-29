// Mockup only: Overnight's Good morning card on last night's real report, drawn in a variant's look in a narrow
// thread (600) and a wide one (736) side by side, each with a stand-in composer showing what the card puts there.
import { createContext, type ReactNode, useContext, useState } from "react";
import { createRoot } from "react-dom/client";

import "./mockup.css";
import "../../src/sessions/overnight.css";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../../src/components/collapsible";
import { cx } from "../../src/components/cx";
import { LabeledDivider } from "../../src/components/labeled-divider";
import { ChevronRightAlt, Sun } from "../../src/icons";
import NIGHT_JSON from "./night.json";

export type Night = {
  at: number;
  ms: number;
  back?: boolean;
  summary: string;
  facts: string[];
  url?: string | null;
  done: { title: string; proof: string; more?: string | null }[];
  left: { title: string; why: string; next?: string | null }[];
  decided: { title: string; why: string; other?: string | null }[];
};
export const NIGHT = NIGHT_JSON as Night;
export type Decided = Night["decided"][number];

export const MARK = "mt-0.5 size-icon-md shrink-0";

/** The summary's first sentence: the outcome, before the detail the agent's last message already gave. */
export const outcome = (summary: string) => summary.match(/^.+?[.;](?=\s|$)/)?.[0].replace(/;$/, ".") ?? summary;

/** What a change of mind puts in the composer: the decision, what it becomes, readable on its own. */
export const changeWords = (each: Decided) => `Change last night's decision\nWas: ${each.title}\nNow: ${each.other}`;
/** What following up a part not done puts there. */
export const nextWords = (each: Night["left"][number]) => `Finish: ${each.title}\n${each.next}`;

/** The narrow column starts with each list's first row open, to show both states at once. */
export const Opened = createContext(false);
const Composer = createContext<{ words: string[]; put: (text: string) => void; take: (text: string) => void }>({ words: [], put: () => {}, take: () => {} });
export const useComposer = () => useContext(Composer);

/** The chevron that turns open with its row. */
export function Turn() {
  return <ChevronRightAlt className="mt-0.5 size-icon-sm shrink-0 text-muted-foreground chevron-motion group-hover:text-foreground group-aria-expanded:rotate-90" />;
}

/**
 * A one-line row: its mark, its title cut to one line, opening to the whole title and what's under it. `end` sits
 * after the title (a few words only, never a sentence).
 */
export function Row({ mark, title, end, children, open, onOpen, flush, start }: { mark?: ReactNode; title: ReactNode; end?: ReactNode; children?: ReactNode; open?: boolean; onOpen?: (open: boolean) => void; flush?: boolean; start?: boolean }) {
  const opened = useContext(Opened);
  const [shut, setShut] = useState(Boolean(start) && opened);
  const isOpen = open ?? shut;
  return (
    <Collapsible open={isOpen} onOpenChange={onOpen ?? setShut}>
      <CollapsibleTrigger className="group flex w-full cursor-pointer items-start gap-3 px-4 py-2.5 text-start hover:bg-fill-subtle focus-visible:focus-ring">
        {mark}
        <span className={cx("min-w-0 flex-1 text-label", isOpen ? "font-medium wrap-break-word" : "truncate")}>{title}</span>
        {end}
        <Turn />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className={cx("flex flex-col text-label text-muted-foreground", flush ? "pb-2" : cx("gap-3 pe-4 pb-3", mark ? "ps-11" : "ps-4"))}>{children}</div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** A list's heading in the card: its words and count. */
export function Heading({ children, count }: { children: ReactNode; count?: number }) {
  return (
    <p className="px-4 pt-4 pb-1.5 text-xs font-medium text-muted-foreground">
      {children} {count !== undefined && <span className="tabular-nums">{count}</span>}
    </p>
  );
}

const hhmm = (at: number) => new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const hours = (ms: number) => `${Math.floor(ms / 3_600_000)}h ${Math.round((ms % 3_600_000) / 60_000)}m`;

/** The stand-in composer: what the card has put there, never sent. */
function ComposerBox({ words }: { words: string[] }) {
  return (
    <div className="mt-6 rounded-composer border border-divider bg-card px-4 py-3 text-sm">
      {words.length === 0 ? <span className="text-muted-foreground">Ask for follow-up changes</span> : <p className="whitespace-pre-wrap">{words.join("\n\n")}</p>}
    </div>
  );
}

function Column({ width, Card, bare }: { width: number; Card: () => ReactNode; bare?: boolean }) {
  const [words, setWords] = useState<string[]>([]);
  const put = (text: string) => setWords((all) => (all.includes(text) ? all : [...all, text]));
  const take = (text: string) => setWords((all) => all.filter((one) => one !== text));
  return (
    <section className="flex w-full flex-col" style={{ maxWidth: width }}>
      <p className="mb-3 text-xs text-muted-foreground">
        {width === 600 ? (bare ? "Narrow thread" : "Narrow thread, first rows open") : "Wide thread"} · {width}px
      </p>
      <div className="rounded-overlay border border-dashed border-divider px-6 py-5">
        <p className="mb-4 text-sm text-muted-foreground italic">…the agent's last message, which says all of it, ends here.</p>
        {!bare && <LabeledDivider role="status">
          <span className="min-w-0 text-center">
            <span className="me-2 w-icon-sm cap-box">
              <Sun className="size-icon-sm" />
            </span>
            {NIGHT.back === false ? "Ended" : "Back"} at {hhmm(NIGHT.at)}, after {hours(NIGHT.ms)}
          </span>
        </LabeledDivider>}
        <Opened.Provider value={width === 600}>
          <Composer.Provider value={{ words, put, take }}>
            <Card />
          </Composer.Provider>
        </Opened.Provider>
        {!bare && <ComposerBox words={words} />}
      </div>
    </section>
  );
}

/** Draws a variant's card in both widths; `bare` for the real card, which draws its own line and fills the real composer. */
export function show(name: string, Card: () => ReactNode, { bare = false } = {}) {
  createRoot(document.getElementById("root")!).render(
    <main className="flex min-h-screen flex-col gap-6 p-8">
      <h1 className="text-sm text-muted-foreground">Good morning card · {name}</h1>
      <div className="flex flex-wrap items-start gap-10">
        <Column width={600} Card={Card} bare={bare} />
        <Column width={736} Card={Card} bare={bare} />
      </div>
    </main>,
  );
}
