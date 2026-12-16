import { useEffect, useRef, useState } from "react";

import { Button } from "../components/button";
import { type Draft, isEmpty } from "../components/composer/draft";
import type { PermissionLevel } from "../components/composer/pickers";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../components/collapsible";
import { ErrorLine } from "../components/error-line";
import { Kbd } from "../components/kbd";
import { HomeDraft } from "../home/home";
import { ChevronDown } from "../icons";
import { ChevronUp } from "../icons/thread";
import { type HomeDraft as DraftState, useHomeDraft } from "../home/start";
import { dropTiles } from "../session/files";
import { HOME_DRAFT } from "../../../shared/session/draft";
import type { Schedule, When } from "../../../shared/schedules";
import { flagValue, readBack, SCHEDULE_WORDS as W } from "../../../shared/scheduled";
import { Advanced, Away } from "./advanced";
import { addSchedule, editSchedule } from "./store";
import { ready, usePicking, WhenRows, whenOf } from "./when";

/** What the form opens on: a schedule to edit, or a starter's name, prompt and when, or nothing. */
export type Seed = {
  schedule?: Schedule;
  name?: string;
  prompt?: string;
  when?: When;
  same?: boolean;
};

// Its composer's own key, for its files only: its words stay in the form, Home's draft untouched.
const KEY = `${HOME_DRAFT}:schedule`;

/** The draft a schedule's start arguments say: its project, place, model, level and account, as Home would send them. */
function stateOf(start: string[] | undefined, project: string | null): DraftState {
  if (!start) return { project, model: null, focus: 0 };
  const arg = (flag: string) => flagValue(start, flag);
  const has = (flag: string) => start.includes(flag);
  const at = arg("--project") ?? null;
  const [provider, model, account] = [arg("--backend"), arg("--model"), arg("--account")];
  const picked =
    provider && model
      ? {
          provider,
          model,
          effort: arg("--effort") ?? null,
          ...(has("--fast") && { fast: true }),
        }
      : undefined;
  return {
    project: at,
    model: picked ?? null,
    pickedModel: picked,
    focus: 0,
    accounts: provider && account !== undefined ? { [provider]: account } : undefined,
    level: arg("--level") as PermissionLevel | undefined,
    overnight: has("--overnight") || undefined,
    spot: at ? { project: at, base: arg("--base") } : undefined,
    scratch: at && has("--scratch") ? at : undefined,
  };
}

const wordsOf = (start: string[]): Draft => {
  const parts = flagValue(start, "--parts");
  return parts ? (JSON.parse(parts) as Draft) : { parts: [flagValue(start, "--text") ?? ""], attachmentIds: [] };
};

// What Rust's check_start refuses: a tile, an image or paste in the text, a note kept as sent.
const carriesFiles = (draft: Draft) => draft.attachmentIds.length > 0 || draft.parts.some((part) => typeof part !== "string" && ("attachmentId" in part || "kept" in part));

/** The head of what's open beside the list: a schedule, or its form. */
export const DETAIL_HEAD = "flex min-h-12 shrink-0 items-center gap-2 px-4 pt-2";

/** New schedule and Edit, in the page's detail: what each run does, in Home's own composer on a draft of its own, and when; the rest is folded away. */
export function ScheduleForm({ seed, onClose, onMade }: { seed: Seed; onClose: () => void; onMade: (id: string) => void }) {
  const home = useHomeDraft().project;
  const editing = seed.schedule;
  const [name, setName] = useState(editing?.name ?? seed.name ?? "");
  const [draft, setDraft] = useState(() => stateOf(editing?.start, home));
  const words = useRef<Draft | undefined>(editing ? wordsOf(editing.start) : seed.prompt ? { parts: [seed.prompt], attachmentIds: [] } : undefined);
  const [picked, setPicked] = usePicking(editing?.when ?? seed.when ?? { kind: "daily", time: "10:00" });
  const [same, setSame] = useState(editing?.same ?? seed.same ?? false);
  const [limit, setLimit] = useState(editing?.limit ?? 0);
  // A new one decides itself after 10 minutes, so a run never hangs on a question while you're away.
  const [deciding, setDeciding] = useState(editing ? Boolean(editing.decide) : true);
  const [decide, setDecide] = useState(String(editing?.decide || 10));
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = useRef<(() => void) | null>(null);
  // Its files go with it, so a cancelled form's don't turn up in the next.
  useEffect(() => () => dropTiles(KEY), []);

  // The composer's send lands here with Home's start arguments; nothing starts now.
  const onStart = (start: string[]) => {
    const when = whenOf(picked);
    if (!when || !ready(picked)) return;
    const given = { name: name.trim(), when, start, same, limit, decide: deciding ? Math.min(Math.max(Number(decide) || 10, 1), 1440) : 0 };
    if (editing) editSchedule(editing.id, given);
    else addSchedule(given, (made) => made && onMade(made.id));
    onClose();
  };
  const schedule = () => {
    if (!words.current || isEmpty(words.current)) return setError(W.prompt);
    if (carriesFiles(words.current)) return setError(W.files);
    setError(null);
    submit.current?.();
  };
  const when = whenOf(picked);

  return (
    <section
      data-slot="schedule-form"
      aria-label={editing ? W.edit : W.new}
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={(event) => {
        // Its popovers are drawn elsewhere and keep their own keys.
        if (event.defaultPrevented || event.nativeEvent.isComposing || !event.currentTarget.contains(event.target as Node)) return;
        // Esc leaves the form, not the sheet or the Library round it.
        if (event.key === "Escape") return event.preventDefault(), event.stopPropagation(), onClose();
        // Enter in a plain field schedules, as it does in the prompt; a list's own search keeps its Enter.
        if (event.key !== "Enter" || !(event.target instanceof HTMLInputElement)) return;
        event.preventDefault();
        if (ready(picked)) schedule();
      }}
    >
      <header className={DETAIL_HEAD}>
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{editing ? W.edit : W.new}</h2>
        <Button variant="ghost" size="sm" onClick={onClose}>
          Cancel
        </Button>
        <Button size="sm" disabled={!ready(picked)} onClick={schedule}>
          {editing ? W.save : W.schedule}
          <Kbd>↵</Kbd>
        </Button>
      </header>
      <div className="scroll-edge-fade flex min-h-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto px-4 pt-1 pb-4">
        <ErrorLine size="sm" error={error} />
        <HomeDraft
          own={{
            draft,
            set: (change) => setDraft((now) => ({ ...now, ...change })),
            key: KEY,
            words: words.current,
            onWords: (next) => ((words.current = next), setError(carriesFiles(next) ? W.files : null)),
            onStart,
            held: words.current && carriesFiles(words.current) ? W.files : undefined,
            submit,
            below: (from) => (
              <>
                <WhenRows value={picked} onChange={setPicked} />
                {when && <p className="text-sm text-quiet-foreground">{readBack(when, !!editing?.runs.length)}</p>}
                <Away limit={limit} onLimit={setLimit} deciding={deciding} onDeciding={setDeciding} decide={decide} onDecide={setDecide} />
                <Collapsible open={open} onOpenChange={setOpen}>
                  <CollapsibleTrigger className="flex cursor-pointer items-center gap-1 rounded-control text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:focus-ring">
                    {W.advanced}
                    {open ? <ChevronUp aria-hidden className="size-icon-sm" /> : <ChevronDown aria-hidden className="size-icon-sm" />}
                  </CollapsibleTrigger>
                  <CollapsibleContent>
                    <div className="pt-4">
                      <Advanced draft={from} same={same} onSame={setSame} name={name} onName={setName} />
                    </div>
                  </CollapsibleContent>
                </Collapsible>
                <Opens asked={from.asked} onOpen={() => setOpen(true)} />
              </>
            ),
          }}
        />
      </div>
    </section>
  );
}

/** A notice's "Choose agent" opens Advanced, where the model is. */
function Opens({ asked, onOpen }: { asked: number; onOpen: () => void }) {
  useEffect(() => void (asked && onOpen()), [asked]);
  return null;
}
