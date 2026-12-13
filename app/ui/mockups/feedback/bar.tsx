// Mockup only: Send feedback remade as ⌘K's glass bar (option A) and as a sheet (option B), drawn from the app's own
// parts in each state the flow can be in. Nothing here sends. Not the app.
import { type ReactNode, useEffect, useRef, useState } from "react";

import { Button } from "../../src/components/button";
import { Checkbox } from "../../src/components/checkbox";
import { TileRemove } from "../../src/components/composer/attachments";
import { cx } from "../../src/components/cx";
import { Dialog, DialogContent, DialogDescription, DialogTitle, SHEET_FRAME } from "../../src/components/dialog";
import { ErrorLine } from "../../src/components/error-line";
import { Kbd } from "../../src/components/kbd";
import { MenuRow } from "../../src/components/menu";
import { Segmented } from "../../src/components/segmented";
import { ArrowUpRight, Bug, CheckCircle, Cursor, ExternalLink, EyeOff, Globe, ListBullets, MagnifyingGlassSmSearch, Plug, Spinner, StickyNote, Undo } from "../../src/icons";

export type View = "empty" | "typed" | "list" | "markup" | "signin" | "duplicate" | "sending" | "sent" | "error" | "offline" | "no-gh";

const NOTE = "Splitting the invoice export by month drops the last month. I asked for one file per month and got eleven: December is missing.";
// What `feedback context` and the page give today (shared/feedback.ts's evidence), redacted as Rust and redact() do.
const SENT: { name: string; sum: string; text?: string }[] = [
  { name: "Where you were", sum: "Split invoice export › Chat" },
  { name: "Recent actions", sum: "4 clicks, last 10 minutes", text: "14:02  Split invoice export\n14:03  Send\n14:05  Changes\n14:06  Send feedback" },
  { name: "System", sum: "Brigadier 0.3.2 · macOS 26.1 · Apple M3 Pro" },
  { name: "App log", sum: "Last 12 lines" },
  { name: "Daemon log", sum: "Last 12 lines" },
  { name: "Agent log", sum: "This chat's last 12 lines" },
];

/** The window the views are drawn at (1440x900), in the four-point units the classes below use. */
const [W, H] = [1440, 900];

/**
 * The window as the screenshot took it, before the bar covered it: the shell's own page, copied once it's drawn and
 * scaled down. `frame` is the scaled size and `scale` the factor, as classes; `marks` draws over it.
 */
export function Shot({ frame, scale, marks }: { frame: string; scale: string; marks?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const timer = setTimeout(() => {
      const shell = document.querySelector<HTMLElement>("[data-shell]");
      if (!shell || !box.current) return;
      const copy = shell.cloneNode(true) as HTMLElement;
      copy.inert = true;
      box.current.replaceChildren(copy);
    }, 900);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div className={cx("relative shrink-0 overflow-hidden rounded-surface bg-background", frame)}>
      <div ref={box} className={cx("h-225 w-360 origin-top-left", scale)} />
      {marks && <Marks />}
      <span aria-hidden className="pointer-events-none absolute inset-0 rounded-surface ring-1 ring-border ring-inset" />
    </div>
  );
}

/** The marks markup.tsx paints, in its colours: a picked part dashed, an arrow, a note, a hidden patch. */
function Marks() {
  const [w, h] = [W, H];
  return (
    <>
      <svg className="absolute inset-0 size-full text-link" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden>
        <rect x={w * 0.37} y={h * 0.38} width={w * 0.36} height={h * 0.13} rx={6} fill="none" stroke="currentColor" strokeWidth={3} strokeDasharray="10 5" />
        <path d={`M${w * 0.84} ${h * 0.27} L${w * 0.745} ${h * 0.37} M${w * 0.745} ${h * 0.37} l2 -22 M${w * 0.745} ${h * 0.37} l22 -2`} fill="none" stroke="currentColor" strokeWidth={3.5} strokeLinecap="round" />
        <rect x={w * 0.015} y={h * 0.86} width={w * 0.15} height={h * 0.08} className="fill-background" />
      </svg>
      <span className="absolute top-1/5 left-3/4 rounded-sm bg-mockup-pin px-2 py-1 text-xs font-semibold text-primary">
        December is missing
      </span>
    </>
  );
}

/** A thing going with the note: its face in a box, two lines, its ✕. */
function Chip({ face, title, detail, open, onOpen, label }: { face: ReactNode; title: string; detail: string; open?: boolean; onOpen?: () => void; label: string }) {
  return (
    <div className={cx("group/tile relative flex items-center gap-2.5 rounded-surface p-1.5 pe-9", open ? "bg-fill-hover" : "bg-fill-subtle")}>
      <button type="button" onClick={onOpen} className="flex min-w-0 cursor-pointer items-center gap-2.5 rounded-sm text-start focus-visible:focus-ring">
        {face}
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-sm">{title}</span>
          <span className="truncate text-xs text-muted-foreground">{detail}</span>
        </span>
      </button>
      <TileRemove label={`Remove ${label}`} onClick={() => {}} />
    </div>
  );
}

function Chips({ view, list }: { view: View; list?: boolean }) {
  return (
    <div className="flex items-center gap-2">
      <Chip label="the screenshot" face={<Shot frame="h-11 w-18" scale="scale-5" />} title="Screenshot" detail={view === "markup" ? "Marking up" : "Click to mark it up"} />
      <Chip
        label="diagnostics"
        open={list}
        face={
          <span className="flex size-control-lg items-center justify-center rounded-icon-button bg-fill text-muted-foreground">
            <ListBullets className="size-icon-md" />
          </span>
        }
        title="Diagnostics"
        detail={`${SENT.length} items · see what's sent`}
      />
    </div>
  );
}

/** What goes with the note, exactly, each one to leave out; the recent actions opened to their text. */
function SentList() {
  return (
    <div className="mx-3 mb-3 flex flex-col gap-px rounded-surface bg-fill-faint p-1.5">
      <p className="px-2.5 pt-1.5 pb-2 text-xs text-muted-foreground">Everything that leaves this Mac with your note. Paths, emails and keys are hidden.</p>
      {SENT.map((each) => (
        <div key={each.name} className="flex flex-col rounded-control px-2.5 py-1.5 hover:bg-fill-subtle">
          <label className="flex cursor-pointer items-center gap-2.5">
            <Checkbox defaultChecked />
            <span className="text-label">{each.name}</span>
            <span className="ms-auto truncate text-xs text-muted-foreground">{each.sum}</span>
          </label>
          {each.text && <pre className="ms-6.5 mt-1.5 rounded-control bg-fill-subtle px-2.5 py-2 font-mono text-2xs leading-4.5 whitespace-pre-wrap text-muted-foreground">{each.text}</pre>}
        </div>
      ))}
    </div>
  );
}

/** The field: the note's words, Enter sends, ⇧Enter a new line. */
function Field({ view, compact }: { view: View; compact?: boolean }) {
  const typed = view !== "empty";
  const [text, setText] = useState(typed ? NOTE : "");
  const held = view === "sending";
  return (
    <div className={cx("flex items-start gap-3 px-5", compact ? "pt-3.5" : "pt-5")}>
      <Bug className="mt-1 size-icon-lg shrink-0 text-muted-foreground" />
      <textarea
        autoFocus
        aria-label="Feedback"
        rows={typed ? 2 : 1}
        readOnly={held}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="What happened, or what would you like?"
        className={cx("min-w-0 flex-1 resize-none bg-transparent text-lg text-foreground outline-none placeholder:text-muted-foreground", held && "text-muted-foreground")}
      />
      <Kbd className="mt-1.5">esc</Kbd>
    </div>
  );
}

/** Its end: the one quiet line on where it goes, and Send. */
function Foot({ children, end }: { children: ReactNode; end?: ReactNode }) {
  return (
    <footer className="flex min-h-12 items-center gap-3 border-t border-divider px-5 py-2 text-xs text-muted-foreground">
      <span className="flex min-w-0 flex-1 items-center gap-1.5 svg:size-icon-sm">{children}</span>
      {end}
    </footer>
  );
}
const send = (words = "Send", disabled = false) => (
  <Button size="sm" disabled={disabled}>
    {words}
    <Kbd>↵</Kbd>
  </Button>
);
const PUBLIC = (
  <>
    <Globe />
    Posts a public issue on GitHub, screenshot included
  </>
);

/** A likely duplicate, under the field: add to it (chosen) or post a new one. */
function Duplicate() {
  const [pick, setPick] = useState<"add" | "new">("add");
  return (
    <div className="mx-3 mb-3 flex items-center gap-3 rounded-surface bg-fill-faint py-2 ps-3.5 pe-2">
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-sm">
          Looks like <span className="text-link">#64</span>
        </span>
        <span className="truncate text-xs text-muted-foreground">Monthly invoice export skips December · open · 3 reports</span>
      </span>
      <div className="w-72 shrink-0">
        <Segmented
          label="Where it goes"
          fill
          value={pick}
          onChange={setPick}
          options={[
            { value: "add", label: "Add yours there" },
            { value: "new", label: "Post as new" },
          ]}
        />
      </div>
    </div>
  );
}

/** First send, not signed in: GitHub's one-time code in the bar, the words kept above it. */
function SignIn() {
  return (
    <div className="mx-3 mb-3 flex items-center gap-4 rounded-surface bg-fill-subtle px-4 py-3.5">
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm font-medium">Sign in to GitHub to post it</span>
        <span className="text-xs text-muted-foreground">Once on this Mac. Enter the code on GitHub; your note waits here and goes by itself.</span>
      </span>
      <code className="font-mono text-lg tracking-widest">8F2C-41AD</code>
      <Button size="sm">
        Copy and open GitHub
        <ArrowUpRight />
      </Button>
    </div>
  );
}

/** No `gh` on this Mac: the same note opens as a filled-in issue on GitHub instead. */
function NoGh() {
  return (
    <div className="mx-3 mb-3 flex items-center gap-4 rounded-surface bg-fill-subtle px-4 py-3.5">
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm font-medium">Finish it on GitHub</span>
        <span className="text-xs text-muted-foreground">Posting from here needs GitHub's gh tool. GitHub opens with your note filled in, and the screenshot copied to paste.</span>
      </span>
      <Button size="sm" variant="ghost">
        Install gh
      </Button>
      <Button size="sm">
        Open on GitHub
        <ArrowUpRight />
      </Button>
    </div>
  );
}

const TOOLS = [
  { value: "point", label: <><Cursor className="size-icon-sm" />Point</> },
  { value: "arrow", label: <><ArrowUpRight className="size-icon-sm" />Arrow</> },
  { value: "box", label: "Box" },
  { value: "note", label: <><StickyNote className="size-icon-sm" />Note</> },
  { value: "hide", label: <><EyeOff className="size-icon-sm" />Hide</> },
] as const;

/** The screenshot opened from its chip: the bar grows to the sheet's width, the tools on top, the note kept below. */
function Markup({ sheet = false }: { sheet?: boolean }) {
  const [tool, setTool] = useState<(typeof TOOLS)[number]["value"]>("point");
  return (
    <div className="flex flex-col">
      <div className="flex h-12 items-center gap-2 px-3">
        <Segmented label="Markup" value={tool} onChange={setTool} options={TOOLS.map((each) => ({ value: each.value, label: <span className="flex items-center gap-1">{each.label}</span> }))} />
        <Button size="sm" variant="ghost">
          <Undo />
          Undo
        </Button>
        <span className="ms-2 truncate text-xs text-muted-foreground">Click a part of the window, or drag around it.</span>
        {!sheet && (
          <Button size="sm" variant="outline" className="ms-auto">
            Done
          </Button>
        )}
      </div>
      <div className="px-3">
        {sheet ? <Shot frame="h-99 w-158" scale="scale-44" marks /> : <Shot frame="h-153 w-245" scale="scale-68" marks />}
      </div>
    </div>
  );
}

/** Option A: one glass bar in ⌘K's place and look, each state of the flow. */
export function FeedbackBar({ view }: { view: View }) {
  const markup = view === "markup";
  const sent = view === "sent";
  return (
    <Dialog open>
      <DialogContent
        showCloseButton={false}
        frame={markup ? "max-w-252 gap-0 p-0" : "max-w-palette gap-0 p-0"}
        top={markup ? undefined : "top-1/5"}
        className="transition-none!"
      >
        <DialogTitle className="sr-only">Send feedback</DialogTitle>
        <DialogDescription className="sr-only">Say what happened or what you'd like; it posts a public issue on GitHub.</DialogDescription>
        {sent ? (
          <div className="flex h-15 items-center gap-3 px-5">
            <CheckCircle className="size-icon-lg shrink-0 text-success" />
            <span className="text-lg">Sent · #97</span>
            <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">Invoice export by month drops December</span>
            <Button size="sm" variant="outline">
              Open
              <ExternalLink />
            </Button>
          </div>
        ) : (
          <>
            {markup && <Markup />}
            <Field view={view} compact={markup} />
            {!markup && (
              <div className="px-5 pt-3.5 pb-4">
                <Chips view={view} list={view === "list"} />
              </div>
            )}
            {view === "list" && <SentList />}
            {view === "duplicate" && <Duplicate />}
            {view === "signin" && <SignIn />}
            {view === "no-gh" && <NoGh />}
            {view === "sending" ? (
              <Foot end={<span className="flex items-center gap-1.5">Hide, it keeps going <Kbd>esc</Kbd></span>}>
                <Spinner className="motion-safe:animate-spin" />
                <span className="shimmer">Checking GitHub for the same report…</span>
              </Foot>
            ) : view === "signin" ? (
              <Foot end={<Button size="sm" variant="ghost">Cancel</Button>}>
                <Spinner className="motion-safe:animate-spin" />
                Waiting for GitHub…
              </Foot>
            ) : view === "error" ? (
              <Foot end={send("Send without screenshot")}>
                <ErrorLine error="GitHub didn't take it: the screenshot is over its 10 MB limit. Your note is kept." />
              </Foot>
            ) : view === "offline" ? (
              <Foot end={send("Send when online")}>
                <Plug />
                You're offline. Your note is kept, and goes when you're back.
              </Foot>
            ) : view === "no-gh" ? (
              <Foot>{PUBLIC}</Foot>
            ) : (
              <Foot end={send(view === "duplicate" ? "Add to #64" : "Send", view === "empty")}>{PUBLIC}</Foot>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Option B: the same pieces as a sheet, the screenshot large and marked beside the field, for visual bugs. */
export function FeedbackSheet() {
  return (
    <Dialog open>
      <DialogContent showCloseButton frame={SHEET_FRAME} className="transition-none!">
        <DialogTitle className="sr-only">Send feedback</DialogTitle>
        <DialogDescription className="sr-only">Mark the screenshot, say what happened; it posts a public issue on GitHub.</DialogDescription>
        <div className="flex min-h-0 flex-1 gap-5 p-5">
          <div className="flex min-w-0 flex-col gap-3">
            <Markup sheet />
          </div>
          <div className="flex w-72 shrink-0 flex-col gap-3 pt-3">
            <h2 className="text-lg font-medium">Send feedback</h2>
            <textarea
              autoFocus
              aria-label="Feedback"
              rows={7}
              defaultValue={NOTE}
              placeholder="What happened, or what would you like?"
              className="resize-none rounded-surface bg-fill-subtle p-3 text-sm text-foreground outline-none placeholder:text-muted-foreground focus-visible:focus-ring"
            />
            <Chip
              label="diagnostics"
              face={
                <span className="flex size-control-lg items-center justify-center rounded-icon-button bg-fill text-muted-foreground">
                  <ListBullets className="size-icon-md" />
                </span>
              }
              title="Diagnostics"
              detail={`${SENT.length} items · see what's sent`}
            />
            <span className="mt-auto flex items-center gap-1.5 text-xs text-muted-foreground svg:size-icon-sm">{PUBLIC}</span>
            {send()}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** ⌘K with "bug" typed: Send feedback found by its other words (bug, report, problem, idea), as the palette draws a command. */
export function PaletteRow() {
  const ROW = "group flex min-h-control-md cursor-pointer items-center gap-3 rounded-control px-2.5 text-sm outline-none select-none data-highlighted:bg-fill";
  return (
    <Dialog open>
      <DialogContent showCloseButton={false} frame="max-w-palette gap-0 p-0" top="top-1/5" className="transition-none!">
        <DialogTitle className="sr-only">Search</DialogTitle>
        <DialogDescription className="sr-only">Find projects and sessions by title or by what was said in them.</DialogDescription>
        <div className="flex h-15 items-center gap-3 border-b border-divider px-5">
          <MagnifyingGlassSmSearch className="size-icon-lg shrink-0 text-muted-foreground" />
          <input autoFocus aria-label="Search" defaultValue="bug" className="min-w-0 flex-1 bg-transparent text-lg text-foreground outline-none" />
          <span className="flex shrink-0 items-center gap-1.5 text-xs text-faint-foreground">
            <Kbd>tab</Kbd>New session
          </span>
          <Kbd>esc</Kbd>
        </div>
        <div className="flex flex-col gap-px px-2 pt-2 pb-2.5">
          <p className="px-2.5 pt-2 pb-1.5 text-xs font-medium text-muted-foreground">Commands</p>
          <div role="option" aria-selected data-highlighted="" className={ROW}>
            <MenuRow
              icon={<Bug />}
              title="Send feedback"
              hint={
                <span className="flex items-center gap-1.5">
                  Open
                  <Kbd>↵</Kbd>
                </span>
              }
            />
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
