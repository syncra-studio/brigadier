// Inline visual mockup card in the chat thread: shows 1–6 HTML/image options as clickable thumbnails
// with one-click Open (in Preview/Compare tab) and Build (sends a normal chat message).
import { useContext, useEffect } from "react";

import {
  buildOptionMessage,
  type Mockup,
  type MockupOption,
  mockupTarget,
  optionCount,
  optionPicture,
} from "../../../shared/mockup";
import { SessionOfThread } from "../accounts/limit";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { ROW } from "../components/thread/activity-row";
import { ArrowUpRight, Check, ImageSquare } from "../icons";
import { Grid } from "../icons/tab";
import { showToast } from "../components/toast";
import { daemonRun } from "../session/composer";
import { answerWith, openQuestion } from "../session/decisions";
import { go } from "../session/sent";
import { openTab } from "../shell/tab-store";
import { rememberMockup } from "./store";

/** An option's picture with its key, opening it: the card's and the Mockups tab's. */
export function OptionPicture({ mockup, option, onOpen }: { mockup: Mockup; option: MockupOption; onOpen: () => void }) {
  const picture = optionPicture(option);
  const mobile = mockup.viewport === "mobile";
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`Open option ${option.key}: ${option.name}`}
      className={cx(
        "group relative block w-full cursor-pointer overflow-hidden rounded-control border border-border bg-fill-subtle focus-visible:focus-ring",
        mobile ? "aspect-9/16 max-h-72" : "aspect-16/10",
      )}
    >
      {picture ? (
        <img
          src={picture}
          alt={`${option.key} · ${option.name}`}
          draggable={false}
          className={cx("size-full select-none", mobile ? "object-contain bg-fill-subtle" : "object-cover object-top bg-mockup-shot")}
        />
      ) : (
        <span className="flex size-full flex-col items-center justify-center gap-1.5 px-3 text-center text-xs text-muted-foreground">
          <ImageSquare className="size-icon-md" />
          <span>Open live preview</span>
        </span>
      )}
      <span className="absolute start-2 top-2 flex items-center gap-1 rounded-capsule bg-popover px-1.5 py-0.5 text-2xs font-medium text-foreground shadow-mockup-control">
        <span>{option.key}</span>
        {option.recommended && <span className="text-muted-foreground">· Recommended</span>}
      </span>
    </button>
  );
}

function OptionThumb({
  mockup,
  option,
  single,
  canBuild,
  onOpen,
  onBuild,
}: {
  mockup: Mockup;
  option: MockupOption;
  single: boolean;
  canBuild: boolean;
  onOpen: () => void;
  onBuild: () => void;
}) {
  return (
    <div className={cx("flex min-w-0 flex-col gap-2 rounded-surface border border-border bg-background p-2", single && "max-w-120")}>
      <OptionPicture mockup={mockup} option={option} onOpen={onOpen} />
      <div className="flex min-w-0 flex-col gap-0.5 px-0.5">
        <span className="truncate text-sm font-medium text-foreground">{option.name}</span>
        {option.why && <span className="line-clamp-2 text-xs text-muted-foreground">{option.why}</span>}
      </div>
      <div className="mt-auto flex items-center gap-1.5 pt-0.5">
        <Button size="xs" variant="outline" onClick={onOpen}>
          Open
        </Button>
        {canBuild && (
          <Button size="xs" variant="soft" onClick={onBuild}>
            <Check />
            {single ? "Build this" : `Build ${option.key}`}
          </Button>
        )}
      </div>
    </div>
  );
}

/**
 * Build's message: the answer to the question card open as it's clicked, keeping any given there. With none, or that card
 * closed meanwhile, a message that answers nothing else waiting, a later question or a plan: it was never theirs.
 */
export function sendBuild(owner: string, mockup: Mockup, option: MockupOption) {
  const text = buildOptionMessage(mockup, option);
  const draft = { parts: [text], attachmentIds: [] };
  const plain = () => {
    const cid = crypto.randomUUID();
    const op = ["mockup", owner, "send", text, "--cid", cid, "--no-answer"];
    void go(daemonRun, owner, { cid, kind: "send", op, draft, at: Date.now(), peer: true }, null);
  };
  const refused = (error: string) => {
    const card = openQuestion(owner);
    if (card) card.show();
    else showToast(error, { tone: "error" });
  };
  const request = openQuestion(owner)?.question.id;
  if (!request || !answerWith(daemonRun, owner, draft, refused, { request, onStale: plain })) plain();
}

/** Inline mockup card rendered directly in the thread (or a quiet text line for legacy logs). */
export function MockupCard({
  mockup,
  text,
  inherited,
}: {
  mockup?: Mockup;
  text?: string;
  inherited?: boolean;
}) {
  const session = useContext(SessionOfThread);
  const owner = session?.id;

  useEffect(() => {
    if (mockup) rememberMockup(mockup);
  }, [mockup]);

  if (!mockup) {
    if (!text) return null;
    return (
      <p className={ROW}>
        <ImageSquare className="size-icon-sm shrink-0" />
        <span className="min-w-0 truncate">{text}</span>
      </p>
    );
  }

  const single = mockup.items.length === 1;
  const canBuild = Boolean(owner && !session?.offline && !inherited);
  const open = (key?: string) => {
    if (!owner) return;
    rememberMockup(mockup);
    openTab(owner, "mockup", mockupTarget(mockup.id, key));
  };
  const build = (option: MockupOption) => {
    if (!owner || !canBuild) return;
    sendBuild(owner, mockup, option);
  };

  const gridCols = single
    ? "grid-cols-1"
    : mockup.items.length === 2
      ? "grid-cols-1 @card-narrow:grid-cols-2"
      : "grid-cols-1 @card-narrow:grid-cols-2 @card-one-row:grid-cols-3";

  return (
    <section
      data-slot="mockup-card-inline"
      aria-label={`Mockup: ${mockup.title}`}
      className="@container flex min-w-0 flex-col gap-2.5 rounded-surface border border-border bg-fill-subtle p-3"
    >
      <div className="flex items-center gap-2">
        <Grid className="size-icon-sm shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate text-sm font-medium text-foreground">{mockup.title}</span>
        <span className="shrink-0 text-xs text-muted-foreground">· {optionCount(mockup.items.length)}</span>
        <span className="flex-1" />
        {owner && (
          <Button size="xs" variant="ghost" onClick={() => open(single ? mockup.items[0]?.key : undefined)}>
            {single ? "Open" : "Compare"}
            <ArrowUpRight className="size-icon-xs" />
          </Button>
        )}
      </div>
      <div className={cx("grid gap-2.5", gridCols)}>
        {mockup.items.map((option) => (
          <OptionThumb
            key={option.key}
            mockup={mockup}
            option={option}
            single={single}
            canBuild={canBuild}
            onOpen={() => open(option.key)}
            onBuild={() => build(option)}
          />
        ))}
      </div>
    </section>
  );
}
