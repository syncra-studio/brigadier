// An approval waiting for the user, in the composer's place (D96).
import { type ReactNode, useEffect, useRef, useState } from "react";

import { APPROVAL_WORDS, ASKED, askWords, lastingYes, moreWaiting, type ApprovalDecision, type PendingApproval } from "../../../../shared/cards";
import { Commit, Cursor, Dock, Globe, Key, PencilSquare, Phone, Sparkle } from "../../icons";
import { typing } from "../../browser/focus-guard";
import { useResting } from "../../daemon";
import { MentionedWorker, openWorker } from "../../workers/live";
import { CodeFile, QUIET } from "../../thread/code-tools";
import { CopyButton } from "../copy-button";
import { cx } from "../cx";
import { ErrorLine } from "../error-line";
import { Kbd } from "../kbd";
import { Tooltip, TooltipContent, TooltipTrigger } from "../tooltip";
import { ActionCard, ActionCardActions, ActionCardTitle, ActionFileList, ActionFreeText, actionButton, CodeSpans, cardKey, DismissButton, forgetCards, inField, StepCounter, ToolBox, useCardKeys } from "./decision-parts";
import { plainText } from "./draft";
import { ComposerField, type ComposerFieldHandle } from "./field";
import { parseSecureForm, SecureFormCard } from "./secure-form";
import type { CardEsc } from "./send-button";
import { approvalWaiting } from "../../../../shared/cards-state";

export type { ApprovalDecision, PendingApproval } from "../../../../shared/cards";

type Shown = { icon: ReactNode; kind: string; title: string; detail?: string; body?: ReactNode; allow?: string; deny?: string; noDeny?: boolean };

/** What the card asks, compactly: its kind, the reason (or the plain question) as the title, the exact thing asked about. */
export function describe(approval: PendingApproval): Shown {
  const { action, command, cwd, paths = [], host, input, body } = approval;
  const words = askWords(approval);
  const prose = body ? (
    <ToolBox prose>
      <CodeSpans text={body} />
    </ToolBox>
  ) : undefined;
  switch (action) {
    case "command":
      return {
        ...words,
        icon: <Dock />,
        body: command && (
          <ToolBox clamp>
            <CodeSpans exact text={command} />
            {cwd && <span className="block text-card-faint">{ASKED.cwd(cwd)}</span>}
            {/* What the command asks for beyond its sandbox (`write /path`, `network`). */}
            {paths.length > 0 && <span className="block text-card-faint">{ASKED.paths(paths)}</span>}
          </ToolBox>
        ),
      };
    case "edit":
      return { ...words, icon: <PencilSquare />, body: paths.length > 0 && <ActionFileList files={paths.map((path) => ({ path }))} /> };
    case "network":
      return { ...words, icon: <Globe />, body: host && <p className="px-4 text-sm text-card-note">{ASKED.host(host)}</p> };
    case "land":
      return {
        ...words,
        icon: <Commit />,
        body: approval.files && (
          <ActionFileList
            files={approval.files.map((file) => ({
              path: file.path,
              trailing: (
                <span className="shrink-0 text-xs font-normal tabular-nums">
                  {file.binary ? (
                    <span className="text-toolbar-foreground">binary</span>
                  ) : (
                    <>
                      <span className="text-success">+{file.insertions}</span> <span className="text-destructive">−{file.deletions}</span>
                    </>
                  )}
                </span>
              ),
            }))}
          />
        ),
      };
    case "plan":
      return {
        ...words,
        icon: <Sparkle />,
        // One still being reviewed or changed isn't the plan to keep yet.
        body: body && !approval.review && !approval.revising ? (
          <div className="group/code relative">
            {prose}
            <div className={cx("absolute end-4 top-1 flex rounded-icon-button bg-code-surface", QUIET)}>
              <CodeFile code={body} name="Plan.md" size="icon-xs" />
              <CopyButton text={body} size="icon-xs" />
            </div>
          </div>
        ) : prose,
      };
    case "message":
      return { ...words, icon: <Sparkle />, body: prose };
    case "browser":
      return { ...words, icon: <Globe />, body: prose };
    case "computer":
      return { ...words, icon: <Cursor />, body: prose };
    case "simulator":
      return { ...words, icon: <Phone />, body: prose };
    default:
      return {
        ...words,
        icon: <Key />,
        body:
          prose ??
          (input && (
            <ToolBox clamp>
              <CodeSpans exact text={input} />
            </ToolBox>
          )),
      };
  }
}

// Deny reasons typed, by session and approval id, outside any card: paging away and back keeps them. Read as each
// card mounts, so not state. Dropped once answered, or by `forgetReasons`.
const reasons = new Map<string, string>();
/** Drops the session's deny reasons for approvals no longer waiting. */
export const forgetReasons = (session: string, keep: ReadonlySet<string>) => forgetCards(reasons, session, keep);

/** Where a card stands among the approvals waiting: "1 of 3", with ‹ › to step between them. */
export type ApprovalStep = { index: number; total: number; onStep: (index: number) => void };

// A button making way for a typed reason: its width eases to nothing, and the row's gap goes with it.
const MAKES_WAY = "makes-way grid data-gone:w-0 data-gone:-ms-2";

const ENTER_KEY = (
  <Kbd variant="card" aria-hidden className="@max-card-narrow/approval-card:hidden">
    ⏎
  </Kbd>
);

/** One label becoming another: the width eases between them while the labels crossfade over it whole, so neither is uncovered from an edge. */
function Morph({ from, to, morphed }: { from: ReactNode; to: ReactNode; morphed: boolean }) {
  const faces = [
    { face: from, gone: morphed || undefined },
    { face: to, gone: !morphed || undefined },
  ];
  return (
    <span className="relative flex items-center">
      {faces.map(({ face, gone }, at) => (
        <span key={at} aria-hidden data-gone={gone} className="makes-way invisible flex items-center gap-1 data-gone:w-0">
          {face}
        </span>
      ))}
      <span className="absolute inset-0 grid place-content-center place-items-center">
        {faces.map(({ face, gone }, at) => (
          <span key={at} aria-hidden={gone} data-gone={gone} className="col-start-1 row-start-1 flex items-center gap-1 transition-opacity motion-reduce:transition-none data-gone:opacity-0">
            {face}
          </span>
        ))}
      </span>
    </span>
  );
}

/**
 * An approval, compact: kind, the reason as the title, the exact command, then [Deny `Esc`] [Allow in this
 * project] [Allow once `⏎`]. Esc denies from anywhere in the view. The card takes focus as it comes, unless the user
 * is typing elsewhere, and Enter anywhere in it answers with its main button (D186); a held Enter counts once, so it can't answer the next card. With `onReason` a field beside the buttons takes
 * what the agent should do instead (D192). With words in it the card turns to refusing (D182): Deny and the lasting
 * yes make way, Allow becomes Send, which denies with the words and never allows. Esc clears the words and
 * brings the card back (D183); only with the field empty does it deny. A second Esc within two seconds stops the turn. A plan has no Deny: its words keep the agent planning (D400).
 * While an answer goes (`busy`) the buttons wait, and a refusal shows its `error` on the card.
 */
export function ApprovalCard({
  approval,
  onAnswer,
  busy,
  error,
  reason = "",
  onReason,
  step,
  dismiss,
  session = "",
  project = false,
  onEsc,
}: {
  approval: PendingApproval;
  /** `reason`: what the user typed with a deny, trimmed; none when empty. */
  onAnswer: (decision: ApprovalDecision, reason?: string) => void;
  busy: boolean;
  error: string | null;
  /** The deny reason typed so far (read as the card mounts), and as it changes; without `onReason` no field. */
  reason?: string;
  onReason?: (text: string) => void;
  step?: ApprovalStep;
  /** Nothing waits on it any more: Dismiss beside its error puts it away. */
  dismiss?: () => void;
  /** Whose card it is: a held plan's reviewer chip opens that worker's tab from it. */
  session?: string;
  /** Its chat is in a project, so a yes can hold there. */
  project?: boolean;
  /** Each Esc on the card, first: true when it was the second of two, which stops the turn. */
  onEsc?: CardEsc;
}) {
  const secureMeta = parseSecureForm(approval);
  const [typed, setTyped] = useState(reason);
  const answer = (decision: ApprovalDecision) => {
    if (!busy) onAnswer(decision, decision === "deny" ? typed.trim() || undefined : undefined);
  };
  const deny = () => answer("deny");
  const shown = describe(approval);
  const asksReason = Boolean(onReason);
  const refusing = asksReason && typed.trim() !== "";
  const primary = () => answer(refusing ? "deny" : "allow");
  const message = approval.action === "message";
  const field = useRef<ComposerFieldHandle>(null);
  const escape = () => {
    if (busy || onEsc?.(!refusing)) return;
    if (refusing) field.current?.set([]);
    else if (!shown.noDeny) deny();
  };
  const card = useRef<HTMLElement>(null);
  const resting = useResting();
  useEffect(() => {
    // Nor from another chat of the split.
    if (secureMeta || resting) return;
    // In the composer's place it takes focus from the composer it hides, which would drop it to the page.
    const active = document.activeElement;
    if ((!inField(active) && !typing()) || active?.closest("[data-slot=composer-card]")) card.current?.focus({ preventScroll: true });
  }, [secureMeta]);
  const reviewing = approval.revising ? undefined : approval.review;
  const waits = approvalWaiting(approval);
  useCardKeys(!busy && !waits && !secureMeta, { enter: primary, escape }, card);

  if (secureMeta) {
    return <SecureFormCard approval={approval} meta={secureMeta} onAnswer={onAnswer} busy={busy} error={error} step={step} onEsc={onEsc} />;
  }

  const lasting = lastingYes(approval, project);
  const allow = shown.allow ?? APPROVAL_WORDS.allowOnce;
  return (
    <ActionCard
      ref={card}
      tabIndex={0}
      aria-label="Approval"
      data-action="approval"
    >
      <div className="flex min-w-0 flex-col gap-2 px-4 pt-3.5 pb-2.5">
        <div className="flex min-w-0 items-center gap-2 text-code leading-5 text-card-kind svg:size-4 svg:shrink-0">
          {shown.icon}
          <span className="shrink-0">{shown.kind}</span>
          {approval.agent && <span className="truncate">· {approval.agent}</span>}
          {step && step.total > 1 && (
            <StepCounter
              noun="request"
              at={step.index}
              count={step.total}
              canBack={step.index > 0}
              canForward={step.index < step.total - 1}
              onStep={(by) => step.onStep(step.index + by)}
              className="ms-auto"
            />
          )}
        </div>
        <div role="alert" aria-atomic="true">
          <ActionCardTitle detail={shown.detail && <CodeSpans text={shown.detail} />}>
            <CodeSpans text={shown.title} />
            {reviewing && (
              <>
                {" "}
                <MentionedWorker id={reviewing.by} onOpen={() => openWorker(session, reviewing.by)} />
                {reviewing.waits && " · waiting for you"}
              </>
            )}
          </ActionCardTitle>
        </div>
      </div>
      {shown.body}
      <ErrorLine error={error} className="px-4 pt-2" actions={dismiss && <DismissButton onClick={dismiss} />} />
      {!waits && (
        <ActionCardActions
          leading={
            asksReason && (
              <ActionFreeText
                className="-ms-2 min-w-40 flex-1 @max-card-one-row/approval-card:basis-full"
                field={
                  <div className="min-w-0 flex-1">
                    <ComposerField
                      ref={field}
                      size="line"
                      label={APPROVAL_WORDS.insteadLabel}
                      placeholder={APPROVAL_WORDS.instead}
                      initial={{ parts: reason ? [reason] : [], attachmentIds: [] }}
                      onChange={(parts) => {
                        const text = plainText(parts);
                        setTyped(text);
                        onReason?.(text);
                      }}
                      onSubmit={(other) => {
                        if (refusing || !other) primary();
                      }}
                      onEscape={escape}
                    />
                  </div>
                }
              />
            )
          }
        >
          {!shown.noDeny && (
            <div data-gone={refusing || undefined} inert={refusing} className={MAKES_WAY}>
              <button type="button" className={actionButton("outline")} disabled={busy} onClick={deny}>
                {shown.deny ?? APPROVAL_WORDS.deny}
                <Kbd variant="card" aria-hidden className="text-muted-foreground @max-card-narrow/approval-card:hidden">
                  Esc
                </Kbd>
              </button>
            </div>
          )}
          {lasting && (
            <div data-gone={refusing || undefined} inert={refusing} className={MAKES_WAY}>
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    className={actionButton("outline")}
                    disabled={busy}
                    onClick={() => answer(lasting.decision)}
                  />
                }
              >
                {lasting.label}
              </TooltipTrigger>
              <TooltipContent>{lasting.tip}</TooltipContent>
            </Tooltip>
            </div>
          )}
          <button
            type="button"
            className={actionButton("primary", "max-w-full")}
            disabled={busy}
            onClick={primary}
          >
            {asksReason ? (
              <Morph
                morphed={refusing}
                from={
                  <>
                    {allow}
                    {ENTER_KEY}
                  </>
                }
                to={
                  <>
                    {message ? APPROVAL_WORDS.sendInstead : APPROVAL_WORDS.send}
                    {ENTER_KEY}
                  </>
                }
              />
            ) : (
              <>
                {allow}
                {ENTER_KEY}
              </>
            )}
          </button>
        </ActionCardActions>
      )}
    </ActionCard>
  );
}

/**
 * The approvals waiting, oldest first, one at a time, in the composer's place as the composer card (D96).
 * Answering one shows the next.
 */
export function ApprovalSlot({
  approvals,
  onAnswer,
  denyReason = true,
  session = "",
  project,
  dismiss,
  error,
  onEsc,
}: {
  approvals: readonly PendingApproval[];
  /** `reason`: what to do instead, typed with a deny. */
  onAnswer: (id: string, decision: ApprovalDecision, reason?: string) => Promise<void>;
  /** The deny reason field (D192). */
  denyReason?: boolean;
  /** Whose approvals they are: what keeps one session's typed reasons from another's. */
  session?: string;
  /** They're in a project, as `ApprovalCard`'s. */
  project?: boolean;
  /** A refused card nothing waits on any more: its Dismiss. */
  dismiss?: (id: string) => (() => void) | undefined;
  /** Rust's refusal, kept with the answer. */
  error?: (id: string) => string | null;
  onEsc?: CardEsc;
}) {
  // The card shown, by id, so another going doesn't change it; where it was, for the one after it when it goes.
  const [shown, setShown] = useState<{ id: string | null; index: number }>({ id: null, index: 0 });
  // Answers on their way and refusals, by id: paging away and back keeps them.
  const [sending, setSending] = useState<ReadonlySet<string>>(new Set());
  const [errors, setErrors] = useState<ReadonlyMap<string, string>>(new Map());
  // One that came while nobody could see the window is simply there when it shows again.
  const [opens] = useState(() => document.visibilityState === "visible");
  const found = approvals.findIndex((each) => each.id === shown.id);
  const at = found >= 0 ? found : Math.min(shown.index, approvals.length - 1);
  const approval = approvals[at];
  if (!approval) return null;
  const { id } = approval;
  const answer = (decision: ApprovalDecision, reason?: string) => {
    // Where a click on the card got to, for a demo that sees one not reach the session (CDP replays the console).
    console.info("approval answer", decision, session, id, sending.has(id) ? "already on its way" : "sending");
    if (sending.has(id)) return;
    setSending((ids) => new Set(ids).add(id));
    setErrors((map) => new Map([...map].filter(([key]) => key !== id)));
    onAnswer(id, decision, reason)
      .then(() => reasons.delete(cardKey(session, id)))
      .catch((cause: unknown) => setErrors((map) => new Map(map).set(id, cause instanceof Error ? cause.message : String(cause))))
      .finally(() => setSending((ids) => new Set([...ids].filter((key) => key !== id))));
  };
  return (
    <div data-slot="approval-slot" className={cx("relative w-full rounded-composer glass", opens && "motion-safe:animate-rail-open")}>
      <ApprovalCard
        key={id}
        approval={approval}
        onAnswer={answer}
        busy={sending.has(id)}
        error={errors.get(id) ?? error?.(id) ?? null}
        reason={reasons.get(cardKey(session, id))}
        onReason={denyReason ? (text) => reasons.set(cardKey(session, id), text) : undefined}
        dismiss={dismiss?.(id)}
        step={{ index: at, total: approvals.length, onStep: (index) => setShown({ id: approvals[index]?.id ?? null, index }) }}
        session={session}
        project={project}
        onEsc={onEsc}
      />
    </div>
  );
}

/** Under a decision on the rail: how many more wait behind it. */
export function MoreWaiting({ more }: { more: number }) {
  if (more <= 0) return null;
  return (
    <p className="px-4 pb-3 text-xs text-toolbar-foreground">
      {moreWaiting(more)}
    </p>
  );
}
