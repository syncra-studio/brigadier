// Every strip the composer's rail can hold, from the real strips on fake data. Not the app: nothing here reaches a daemon.
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";

import "./mockup.css";
// First, as main.tsx has it: the modules load in the app's own order.
import "../../src/panel/create-pr";
import approvals from "../../../shared/samples/approval-cards.json";
import questions from "../../../shared/samples/question-cards.json";
import type { PendingApproval, PendingQuestion } from "../../../shared/cards";
import { NIGHT_WORDS as N } from "../../../shared/session/composer";
import { Button } from "../../src/components/button";
import { ApprovalSlot } from "../../src/components/composer/approval";
import { Composer, ComposerFooter, ComposerPill, ComposerTools, PillDivider, PlusButton } from "../../src/components/composer/composer";
import { EffortBars } from "../../src/components/composer/effort-menu";
import { QuestionCard } from "../../src/components/composer/question";
import { QueueCard, type QueuedMessage } from "../../src/components/composer/queue";
import { ActionCardActions } from "../../src/components/composer/decision-parts";
import { ComposerRail, Notices, RailItem, WaitingRow } from "../../src/components/composer/rail";
import { SendButton } from "../../src/components/composer/send-button";
import { cx } from "../../src/components/cx";
import { TooltipProvider } from "../../src/components/tooltip";
import { ChevronDown, Globe, HandRaised, Moon, ShieldTerminal, Terminal } from "../../src/icons";
import { WorkersStrip } from "../../src/workers/strip";
import type { Worker } from "../../src/workers/chip";

const nothing = () => {};
const never = async () => {};
const now = Date.now();

const message = (id: string, text: string, more?: Partial<QueuedMessage>): QueuedMessage => ({ id, draft: { parts: [text], attachmentIds: [] }, state: "queued", ...more });
const QUEUE = [
  message("q1", "Also make the empty state match the new sidebar"),
  message("q2", "pnpm build", { shell: true }),
  message("q3", "Then open a pull request with a short summary", { to: { name: "Model picker" } }),
];
const worker = (id: string, name: string, kind: Worker["kind"], word: string, more?: Partial<Worker>): Worker => ({ id, name, kind, word, startedAt: now - 7 * 60_000, ...more });
const ONE = [worker("w1", "Composer menus glass", "working", "Working", { now: "Running pnpm build", added: 212, removed: 64 })];
const MANY = [...ONE, worker("w2", "Model picker", "needsYou", "Needs you", { startedAt: now - 12 * 60_000 }), worker("w3", "Library list", "paused", "Paused", { startedAt: now - 20 * 60_000 })];
const NOTICES = [
  { id: 1, level: "info" as const, text: "Reconnected. Nothing was lost." },
  { id: 2, level: "warning" as const, text: "This account is at 92% of its 5-hour limit. The session moves to your next account when it runs out." },
  { id: 3, level: "error" as const, text: "The agent stopped: connection lost while running pnpm build", action: <Button size="xs" variant="ghost">Retry</Button> },
];

/** The rail's quiet row (rail.tsx's RailRow). */
const ROW = "flex min-h-control-md items-center gap-2 px-3 text-sm text-muted-foreground";

/** The card with a still field, and the session's footer: +, the level and Overnight, then the model, the effort and Send. */
function Card({ words = "Reply…", running = false }: { words?: string; running?: boolean }) {
  return (
    <div data-slot="composer-card" className="relative flex w-full cursor-text flex-col gap-1 rounded-composer bg-composer p-2 shadow-composer">
      <div data-slot="composer-field" className="min-h-composer px-2 py-2.5 text-sm text-placeholder">{words}</div>
      <ComposerFooter>
        <ComposerTools>
          <PlusButton />
          <ComposerPill><ShieldTerminal />Auto</ComposerPill>
          <PillDivider />
          <ComposerPill><Moon />{N.pill}</ComposerPill>
        </ComposerTools>
        <ComposerPill><Terminal /><span className="text-foreground">Opus 5.5</span></ComposerPill>
        <ComposerPill><EffortBars at={1} count={5} />Medium</ComposerPill>
        <SendButton empty running={running} canStop={running} onSend={nothing} onStop={nothing} />
      </ComposerFooter>
    </div>
  );
}

/** Home's one row: + and the field, the moon and Send, where and how under it. */
function HomeCard() {
  return (
    <>
      <div data-slot="composer-card" className="relative flex w-full cursor-text flex-col gap-1 rounded-composer bg-composer p-2 shadow-composer">
        <div className="flex items-center gap-1">
          <PlusButton />
          <div data-slot="composer-field" className="min-w-0 flex-1 px-2 text-sm text-placeholder">Do anything</div>
          <SendButton empty running={false} canStop={false} onSend={nothing} onStop={nothing} />
        </div>
      </div>
      <div className="flex min-w-0 items-center gap-1 px-1 pt-1.5">
        <ComposerPill><span className="text-foreground">iBeep</span><span className="text-faint-foreground">/</span>main<ChevronDown className="text-faint-foreground" /></ComposerPill>
        <ComposerPill><ShieldTerminal />Auto</ComposerPill>
        <span className="flex-1" />
        <ComposerPill><Terminal /><span className="text-foreground">Opus 5.5</span></ComposerPill>
        <ComposerPill><EffortBars at={1} count={5} />Medium</ComposerPill>
      </div>
    </>
  );
}

/** `?set=quiet|cards|whole` shows one part of the page. */
const SET = new URLSearchParams(location.search).get("set");

function Shot({ title, note, home, set, children }: { title: string; note?: string; home?: boolean; set: "quiet" | "cards" | "whole"; children: ReactNode }) {
  if (SET && SET !== set) return null;
  return (
    <section className="flex flex-col gap-2">
      <div className="px-5">
        <h2 className="text-sm font-medium">{title}</h2>
        {note && <p className="text-xs text-muted-foreground">{note}</p>}
      </div>
      <div className={cx("rounded-content-card border border-border pt-6", home && "home-tint home-composer")}>{children}</div>
    </section>
  );
}

const approval = (id: string) => (approvals as unknown as PendingApproval[]).find((each) => each.id === id)!;
const question = (id: string) => (questions as unknown as PendingQuestion[]).find((each) => each.id === id)!;

createRoot(document.getElementById("root")!).render(
  <TooltipProvider>
    <main className="mx-auto grid max-w-screen-2xl grid-cols-1 items-start gap-x-6 gap-y-10 p-8 xl:grid-cols-2">
      <Shot set="whole" title="1 · Home: a notice on the glass bar" note="Home has one strip, the notice. It takes the bar's glass." home>
        <Composer>
          <ComposerRail>
            <Notices notices={NOTICES.slice(1, 2)} onDismiss={nothing} />
          </ComposerRail>
          <HomeCard />
        </Composer>
      </Shot>

      <Shot set="quiet" title="2 · A notice" note="Three wait here, one at a time: an error with Retry, then the warning and the note.">
        <Composer>
          <ComposerRail>
            <Notices notices={NOTICES} onDismiss={nothing} />
          </ComposerRail>
          <Card />
        </Composer>
      </Shot>

      <Shot set="quiet" title="3 · Queued messages" note="What you sent while it works: a message, a shell command, one for a worker.">
        <Composer>
          <ComposerRail>
            <QueueCard items={QUEUE} steer canEdit onResume={nothing} onSteer={nothing} onRemove={nothing} onEdit={nothing} onToSession={nothing} onMove={nothing} />
          </ComposerRail>
          <Card running />
        </Composer>
      </Shot>

      <Shot set="quiet" title="4 · The queue, paused">
        <Composer>
          <ComposerRail>
            <QueueCard items={QUEUE.slice(0, 2)} paused canEdit onResume={nothing} onSteer={nothing} onRemove={nothing} onEdit={nothing} onToSession={nothing} onMove={nothing} />
          </ComposerRail>
          <Card />
        </Composer>
      </Shot>

      <Shot set="quiet" title="5 · Live work: one worker">
        <Composer>
          <ComposerRail>
            <WorkersStrip workers={ONE} act={never} />
          </ComposerRail>
          <Card running />
        </Composer>
      </Shot>

      <Shot set="quiet" title="6 · Live work: several, opened">
        <Composer>
          <ComposerRail>
            <WorkersStrip workers={MANY} act={never} initiallyOpen />
          </ComposerRail>
          <Card running />
        </Composer>
      </Shot>

      <Shot set="quiet" title="7 · Overnight, while you look in">
        <Composer>
          <ComposerRail>
            <RailItem label={N.pill}>
              <div className="flex items-center gap-2 px-3.5 py-2 text-sm">
                <Moon className="moonlit size-icon-md shrink-0" />
                <span className="min-w-0 flex-1 truncate">
                  2h 14m in<span className="text-muted-foreground"> · 3 of 5 done</span>
                </span>
                <Button size="xs" variant="soft">{N.imBack}</Button>
              </div>
            </RailItem>
          </ComposerRail>
          <Card running />
        </Composer>
      </Shot>

      <Shot set="quiet" title="8 · The agent works in a browser tab">
        <Composer>
          <ComposerRail>
            <RailItem label="Browser">
              <div className={ROW}>
                <Globe aria-hidden className="size-icon-sm shrink-0" />
                <span className="min-w-0 flex-1 truncate">
                  <span className="font-medium text-foreground">Claude</span> is working in github.com · Reading the pull request…
                </span>
                <Button size="xs" variant="ghost">Watch</Button>
                <Button size="xs" variant="ghost">Stop</Button>
              </div>
            </RailItem>
          </ComposerRail>
          <Card running />
        </Composer>
      </Shot>

      <Shot set="cards" title="9 · The agent waits for you in a tab" note="A card waiting for you shows its whole frame, a small gap above the composer.">
        <Composer>
          <ComposerRail>
            <RailItem variant="decision" label="Waiting for you">
              <div className={ROW}>
                <HandRaised aria-hidden className="size-icon-sm shrink-0 text-warning" />
                <span className="min-w-0 flex-1 truncate">
                  <span className="font-medium text-foreground">Claude</span> waits in accounts.google.com: sign in to Google
                </span>
                <Button size="xs">Open tab</Button>
              </div>
            </RailItem>
          </ComposerRail>
          <Card />
        </Composer>
      </Shot>

      <Shot set="cards" title="10 · A decision put aside">
        <Composer>
          <ComposerRail>
            <WaitingRow count={2} onShow={nothing} />
          </ComposerRail>
          <Card />
        </Composer>
      </Shot>

      <Shot set="cards" title="11 · A question">
        <Composer>
          <ComposerRail>
            <RailItem variant="decision" label="Waiting for you">
              <QuestionCard question={question("pq-one")} onAnswer={never} onDismiss={nothing} session="mock" run={async () => ({ ok: true })} />
            </RailItem>
          </ComposerRail>
          <Card />
        </Composer>
      </Shot>

      <Shot set="cards" title="12 · Before you go" note="Overnight has all its answers and is ready to start.">
        <Composer>
          <ComposerRail>
            <RailItem variant="decision" label={N.beforeYouGo}>
              <div className="flex flex-col gap-1 px-4 pt-4">
                <p className="text-sm font-medium">{N.ready}</p>
                <p className="text-label text-muted-foreground">It will finish the composer menus, run the checks and leave a report.</p>
              </div>
              <ActionCardActions leading={<span className="min-w-0 flex-1 text-xs text-muted-foreground">{N.awake()}</span>}>
                <Button size="sm"><Moon />{N.start}</Button>
              </ActionCardActions>
            </RailItem>
          </ComposerRail>
          <Card />
        </Composer>
      </Shot>

      <Shot set="cards" title="13 · An approval" note="It takes the composer's place until you answer.">
        <Composer>
          <ApprovalSlot approvals={[approval("pa-command"), approval("pa-edit")]} onAnswer={never} session="mock" />
        </Composer>
      </Shot>

      <Shot set="whole" title="14 · Everything at once" note="Live work, Overnight, a notice and the queue, in the order the app stacks them.">
        <Composer>
          <ComposerRail>
            <WorkersStrip workers={MANY} act={never} />
            <RailItem label={N.pill}>
              <div className="flex items-center gap-2 px-3.5 py-2 text-sm">
                <Moon className="moonlit size-icon-md shrink-0" />
                <span className="min-w-0 flex-1 truncate">
                  2h 14m in<span className="text-muted-foreground"> · 3 of 5 done</span>
                </span>
                <Button size="xs" variant="soft">{N.imBack}</Button>
              </div>
            </RailItem>
            <Notices notices={NOTICES} onDismiss={nothing} />
            <QueueCard items={QUEUE} steer canEdit onResume={nothing} onSteer={nothing} onRemove={nothing} onEdit={nothing} onToSession={nothing} onMove={nothing} />
          </ComposerRail>
          <Card running />
        </Composer>
      </Shot>
    </main>
  </TooltipProvider>,
);
