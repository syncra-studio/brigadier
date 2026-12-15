import { useEffect, useRef, useState } from "react";

import { Button } from "../components/button";
import { type Draft, isEmpty } from "../components/composer/draft";
import type { PermissionLevel } from "../components/composer/pickers";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../components/collapsible";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "../components/dialog";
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
import { Advanced } from "./advanced";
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

/** New schedule and Edit: what each run does, in Home's own composer on a draft of its own, and when; the rest is folded away. */
export function ScheduleForm({ seed, onClose }: { seed: Seed; onClose: () => void }) {
  const home = useHomeDraft().project;
  const editing = seed.schedule;
  const [name, setName] = useState(editing?.name ?? seed.name ?? "");
  const [draft, setDraft] = useState(() => stateOf(editing?.start, home));
  const words = useRef<Draft | undefined>(editing ? wordsOf(editing.start) : seed.prompt ? { parts: [seed.prompt], attachmentIds: [] } : undefined);
  const [picked, setPicked] = usePicking(editing?.when ?? seed.when ?? { kind: "daily", time: "10:00" });
  const [same, setSame] = useState(editing?.same ?? seed.same ?? false);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = useRef<(() => void) | null>(null);
  // Its files go with it, so a cancelled form's don't turn up in the next.
  useEffect(() => () => dropTiles(KEY), []);

  // The composer's send lands here with Home's start arguments; nothing starts now.
  const onStart = (start: string[]) => {
    const when = whenOf(picked);
    if (!when || !ready(picked)) return;
    const given = { name: name.trim(), when, start, same };
    if (editing) editSchedule(editing.id, given);
    else addSchedule(given);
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
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        frame="max-w-install-dialog gap-4 overflow-x-hidden overflow-y-auto p-5"
        // Enter in a plain field schedules, as it does in the prompt; a list's own search keeps its Enter.
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.defaultPrevented || event.nativeEvent.isComposing || !(event.target instanceof HTMLInputElement) || !event.currentTarget.contains(event.target)) return;
          event.preventDefault();
          if (ready(picked)) schedule();
        }}
      >
        <DialogHeader>
          <DialogTitle>{editing ? W.edit : W.new}</DialogTitle>
        </DialogHeader>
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
        <ErrorLine size="sm" error={error} />
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!ready(picked)} onClick={schedule}>
            {editing ? W.save : W.schedule}
            <Kbd>↵</Kbd>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A notice's "Choose agent" opens Advanced, where the model is. */
function Opens({ asked, onOpen }: { asked: number; onOpen: () => void }) {
  useEffect(() => void (asked && onOpen()), [asked]);
  return null;
}
