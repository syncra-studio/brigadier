import { type ReactNode, useRef, useState } from "react";

import { handoffMessage, type EvidenceName } from "../../../shared/feedback";
import { openLink } from "../browser/links";
import { Button } from "../components/button";
import { Checkbox } from "../components/checkbox";
import { TileRemove } from "../components/composer/attachments";
import { cx } from "../components/cx";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../components/dialog";
import { ErrorLine } from "../components/error-line";
import { Kbd } from "../components/kbd";
import { Segmented } from "../components/segmented";
import { showToast } from "../components/toast";
import { ArrowUpRight, Bug, CheckCircle, ExternalLink, Globe, ListBullets, Plug, Spinner } from "../icons";
import { errorText } from "../onboarding/api";
import { Markup } from "./markup";
import { copyFeedback, done, evidenceOf, feedback, hideFeedback, issueOf, sendFeedback, sentNames, stopFeedback } from "./state";

/** A thing going with the note: its face, two lines, and its ✕ when it can be left out. */
function Chip({ face, title, detail, open, onOpen, onRemove }: { face: ReactNode; title: string; detail: string; open?: boolean; onOpen: () => void; onRemove?: () => void }) {
  return (
    <div className={cx("group/tile relative flex items-center gap-2.5 rounded-surface p-1.5", onRemove ? "pe-9" : "pe-3", open ? "bg-fill-hover" : "bg-fill-subtle")}>
      <button type="button" onClick={onOpen} className="flex min-w-0 cursor-pointer items-center gap-2.5 rounded-sm text-start focus-visible:focus-ring">
        {face}
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-sm">{title}</span>
          <span className="truncate text-xs text-muted-foreground">{detail}</span>
        </span>
      </button>
      {onRemove && <TileRemove label={`Remove ${title.toLowerCase()}`} onClick={onRemove} />}
    </div>
  );
}

/** A diagnostic in a few words: its one line, else how many lines it has. */
const sumOf = (text: string) => {
  const lines = text.split("\n").filter(Boolean);
  return lines.length === 1 ? lines[0]! : `${lines.length} lines`;
};

/** What goes with the note, exactly: each one to leave out, and opened to its text. */
function SentList({ locked }: { locked: boolean }) {
  const state = feedback.use();
  const evidence = evidenceOf(state);
  const [shown, show] = useState<EvidenceName | null>(null);
  const toggle = (name: EvidenceName, on: boolean) => feedback.set({ ...state, left: on ? state.left.filter((each) => each !== name) : [...state.left, name] });
  return (
    <div className="mx-3 mb-3 flex max-h-80 flex-col gap-px overflow-y-auto rounded-surface bg-fill-faint p-1.5">
      <p className="px-2.5 pt-1.5 pb-2 text-xs text-muted-foreground">Everything that leaves this computer with your note. Paths, emails and keys are hidden.</p>
      {sentNames(state).map((name) => (
        <div key={name} className="flex flex-col rounded-control px-2.5 py-1.5 hover:bg-fill-subtle">
          <div className="flex items-center gap-2.5">
            <Checkbox aria-label={name} disabled={locked} checked={!state.left.includes(name)} onCheckedChange={(on) => toggle(name, on)} />
            <button type="button" className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-sm text-start focus-visible:focus-ring" onClick={() => show(shown === name ? null : name)}>
              <span className="shrink-0 text-label">{name}</span>
              <span className="ms-auto truncate text-xs text-muted-foreground">{sumOf(evidence[name]!)}</span>
            </button>
          </div>
          {shown === name && <pre className="ms-6.5 mt-1.5 rounded-control bg-fill-subtle px-2.5 py-2 font-mono text-2xs leading-4.5 whitespace-pre-wrap text-muted-foreground">{evidence[name]}</pre>}
        </div>
      ))}
    </div>
  );
}

/** A step in the bar under the field: a title, what to do, and its buttons. */
function Panel({ title, children, end }: { title: string; children: ReactNode; end: ReactNode }) {
  return (
    <div className="mx-3 mb-3 flex items-center gap-4 rounded-surface bg-fill-subtle px-4 py-3.5">
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm font-medium">{title}</span>
        <span className="text-xs text-muted-foreground">{children}</span>
      </span>
      {end}
    </div>
  );
}

/** Its end: one quiet line on where it goes or how it's going, and what Enter does. */
function Foot({ children, end }: { children: ReactNode; end?: ReactNode }) {
  return (
    <footer className="flex min-h-12 items-center gap-3 border-t border-divider px-5 py-2 text-xs text-muted-foreground">
      <span className="flex min-w-0 flex-1 items-center gap-1.5 svg:size-icon-sm">{children}</span>
      {end}
    </footer>
  );
}
const SendButton = ({ words = "Send", disabled = false, onClick }: { words?: string; disabled?: boolean; onClick: () => void }) => (
  <Button size="sm" disabled={disabled} onClick={onClick}>
    {words}
    <Kbd>↵</Kbd>
  </Button>
);
const tryIt = (work: Promise<unknown>) => void work.catch((cause) => showToast(errorText(cause), { tone: "error", report: false }));

/**
 * Send feedback: one glass bar in ⌘K's place, one field. The window's screenshot and diagnostics go with it, and Enter
 * posts a public issue on GitHub; a likely duplicate, GitHub's sign-in the first time, and how it went all show in it.
 */
export function FeedbackBar() {
  const state = feedback.use();
  const { phase, shot, note } = state;
  const [marking, mark] = useState(false);
  const [listing, list] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const going = phase.at === "busy" || phase.at === "signin" || phase.at === "offline";
  const markup = marking && !going && shot !== null;
  const names = sentNames(state).filter((name) => !state.left.includes(name));
  const primary = () =>
    phase.at === "error" && phase.withoutShot ? void sendFeedback(true) : phase.at === "write" || phase.at === "duplicate" || phase.at === "error" ? void sendFeedback() : undefined;
  const sending = phase.at === "duplicate" ? (state.add ? `Add to #${phase.draft.duplicate}` : "Post as new") : phase.at === "error" ? (phase.withoutShot ? "Send without screenshot" : "Try again") : "Send";
  return (
    <Dialog
      open={state.open}
      onOpenChange={(next) => {
        if (next) return;
        if (markup) return mark(false);
        list(false);
        hideFeedback();
      }}
    >
      <DialogContent
        data-feedback=""
        showCloseButton={false}
        frame={markup ? "max-w-252 gap-0 p-0" : "max-w-palette gap-0 p-0"}
        top={markup ? undefined : "top-1/5"}
        className="transition-none!"
        initialFocus={field}
      >
        <DialogTitle className="sr-only">Send feedback</DialogTitle>
        <DialogDescription className="sr-only">Say what happened or what you'd like. It posts a public issue on GitHub.</DialogDescription>
        {phase.at === "sent" ? (
          <div className="flex h-15 items-center gap-3 px-5">
            <CheckCircle className="size-icon-lg shrink-0 text-success" />
            <span className="text-lg">{phase.added ? "Added to" : "Sent ·"} #{issueOf(phase.url)}</span>
            <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">{phase.title}</span>
            <Button size="sm" variant="outline" onClick={() => (openLink(phase.url), done())}>
              Open
              <ExternalLink />
            </Button>
          </div>
        ) : (
          <>
            {markup && (
              <Markup
                shot={shot}
                marks={state.marks}
                add={(m) => feedback.set({ ...feedback.get(), marks: [...feedback.get().marks, m] })}
                undo={() => feedback.set({ ...feedback.get(), marks: feedback.get().marks.slice(0, -1) })}
                done={() => mark(false)}
              />
            )}
            <div className={cx("flex items-start gap-3 px-5", markup ? "pt-3.5 pb-4" : "pt-5")}>
              <Bug className="mt-1 size-icon-lg shrink-0 text-muted-foreground" />
              <textarea
                ref={field}
                aria-label="Feedback"
                rows={1}
                readOnly={going}
                value={note}
                maxLength={8000}
                onChange={(e) => feedback.set({ ...state, note: e.target.value, ...(phase.at === "duplicate" && { phase: { at: "write" } }) })}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
                  e.preventDefault();
                  primary();
                }}
                placeholder="What happened, or what would you like?"
                className={cx(
                  "field-sizing-content max-h-40 min-w-0 flex-1 resize-none bg-transparent text-lg text-foreground outline-none placeholder:text-muted-foreground",
                  going && "text-muted-foreground",
                )}
              />
              <Kbd className="mt-1.5">esc</Kbd>
            </div>
            {!markup && (
              <>
                <div className="flex items-center gap-2 px-5 pt-3.5 pb-4">
                  {shot && (
                    <Chip
                      face={<img src={shot.image} alt="" className="h-11 w-18 shrink-0 rounded-surface object-cover object-top-left" />}
                      title="Screenshot"
                      detail={state.marks.length ? `${state.marks.length} ${state.marks.length === 1 ? "mark" : "marks"}` : "Click to mark it up"}
                      onOpen={() => !going && mark(true)}
                      onRemove={going ? undefined : () => feedback.set({ ...state, shot: null, marks: [] })}
                    />
                  )}
                  <Chip
                    face={
                      <span className="flex size-control-lg items-center justify-center rounded-icon-button bg-fill text-muted-foreground">
                        <ListBullets className="size-icon-md" />
                      </span>
                    }
                    title="Diagnostics"
                    detail={state.loading ? "Loading…" : names.length ? `${names.length} ${names.length === 1 ? "item" : "items"} · see what's sent` : "None sent"}
                    open={listing}
                    onOpen={() => list(!listing)}
                  />
                </div>
                {listing && <SentList locked={going} />}
              </>
            )}
            {phase.at === "duplicate" && (
              <div className="mx-3 mb-3 flex items-center gap-3 rounded-surface bg-fill-faint py-2 ps-3.5 pe-2">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="text-sm">
                    Looks like{" "}
                    <button type="button" className="cursor-pointer text-link hover:underline" onClick={() => phase.draft.duplicate_url && openLink(phase.draft.duplicate_url)}>
                      #{phase.draft.duplicate}
                    </button>
                  </span>
                  <span className="truncate text-xs text-muted-foreground">{phase.draft.duplicate_title}</span>
                </span>
                <div className="w-72 shrink-0">
                  <Segmented
                    label="Where it goes"
                    fill
                    value={state.add ? "add" : "new"}
                    onChange={(pick) => feedback.set({ ...state, add: pick === "add" })}
                    options={[
                      { value: "add", label: "Add yours there" },
                      { value: "new", label: "Post as new" },
                    ]}
                  />
                </div>
              </div>
            )}
            {phase.at === "signin" && (
              <Panel
                title="Sign in to GitHub to post it"
                end={
                  <>
                    <code className="font-mono text-lg tracking-widest">{phase.code}</code>
                    <Button size="sm" onClick={() => tryIt(navigator.clipboard.writeText(phase.code).then(() => openLink(phase.url)))}>
                      Copy and open GitHub
                      <ArrowUpRight />
                    </Button>
                  </>
                }
              >
                Once on this computer. Enter the code on GitHub; your note waits here and goes by itself.
              </Panel>
            )}
            {phase.at === "handoff" && (
              <Panel
                title="Finish it on GitHub"
                end={
                  <>
                    {phase.posted.text && (
                      <Button size="sm" variant="ghost" onClick={() => tryIt(copyFeedback(phase.posted.text))}>
                        Copy text
                      </Button>
                    )}
                    {shot && (
                      <Button size="sm" variant="ghost" onClick={() => tryIt(copyFeedback())}>
                        Copy screenshot
                      </Button>
                    )}
                    <Button size="sm" onClick={done}>
                      Done
                    </Button>
                  </>
                }
              >
                {handoffMessage(phase.posted, phase.duplicate, !!shot)}
              </Panel>
            )}
            {phase.at === "busy" ? (
              <Foot
                end={
                  <span className="flex items-center gap-1.5">
                    Hide, it keeps going <Kbd>esc</Kbd>
                  </span>
                }
              >
                <Spinner className="motion-safe:animate-spin" />
                <span className="shimmer">{phase.words}</span>
              </Foot>
            ) : phase.at === "signin" ? (
              <Foot
                end={
                  <Button size="sm" variant="ghost" onClick={stopFeedback}>
                    Cancel
                  </Button>
                }
              >
                <Spinner className="motion-safe:animate-spin" />
                Waiting for GitHub…
              </Foot>
            ) : phase.at === "offline" ? (
              <Foot
                end={
                  <Button size="sm" variant="ghost" onClick={stopFeedback}>
                    Cancel
                  </Button>
                }
              >
                <Plug />
                You're offline. Your note is kept, and goes when you're back.
              </Foot>
            ) : phase.at === "error" ? (
              <Foot end={<SendButton words={sending} onClick={primary} />}>
                <ErrorLine error={`${phase.why} Your note is kept.`} />
              </Foot>
            ) : phase.at === "handoff" ? null : (
              <Foot end={<SendButton words={sending} disabled={!note.trim()} onClick={primary} />}>
                <Globe />
                {shot ? "Posts a public issue on GitHub, screenshot included" : "Posts a public issue on GitHub"}
              </Foot>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
