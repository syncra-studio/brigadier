import { useEffect, useRef, useState } from "react";

import { Button } from "../components/button";
import { type Draft, isEmpty } from "../components/composer/draft";
import type { PermissionLevel } from "../components/composer/pickers";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "../components/dialog";
import { ErrorLine } from "../components/error-line";
import { Input } from "../components/input";
import { Kbd } from "../components/kbd";
import { HomeDraft } from "../home/home";
import { HandRaised } from "../icons";
import { type HomeDraft as DraftState, useHomeDraft } from "../home/start";
import { dropTiles } from "../session/files";
import { HOME_DRAFT } from "../../../shared/session/draft";
import type { Schedule, When } from "../../../shared/schedules";
import { flagValue, SCHEDULE_WORDS as W } from "../../../shared/scheduled";
import { openScheduled } from "./route";
import { addSchedule, editSchedule } from "./store";
import { ready, usePicking, WhenPicker, whenOf } from "./when";

/** What the form opens on: a schedule to edit, or a starter's name, prompt and when, or nothing. */
export type Seed = {
  schedule?: Schedule;
  name?: string;
  prompt?: string;
  when?: When;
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

/** New schedule and Edit: a name, Home's own composer on a draft of its own, and when, as wide as Home's composer. */
export function ScheduleForm({ seed, onClose }: { seed: Seed; onClose: () => void }) {
  const home = useHomeDraft().project;
  const editing = seed.schedule;
  const [name, setName] = useState(editing?.name ?? seed.name ?? "");
  const [draft, setDraft] = useState(() => stateOf(editing?.start, home));
  const words = useRef<Draft | undefined>(editing ? wordsOf(editing.start) : seed.prompt ? { parts: [seed.prompt], attachmentIds: [] } : undefined);
  const [picked, setPicked] = usePicking(editing?.when ?? seed.when);
  const [error, setError] = useState<string | null>(null);
  const [level, setLevel] = useState<PermissionLevel>();
  const submit = useRef<(() => void) | null>(null);
  // Its files go with it, so a cancelled form's don't turn up in the next.
  useEffect(() => () => dropTiles(KEY), []);

  // The composer's send lands here with Home's start arguments; nothing starts now.
  const onStart = (start: string[]) => {
    const when = whenOf(picked);
    if (!when || !ready(picked)) return;
    const given = { name: name.trim(), when, start };
    if (editing) editSchedule(editing.id, given);
    else addSchedule(given, (made) => made && openScheduled(made.id));
    onClose();
  };
  const schedule = () => {
    if (!words.current || isEmpty(words.current)) return setError(W.prompt);
    if (carriesFiles(words.current)) return setError(W.files);
    setError(null);
    submit.current?.();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent frame="box-content max-w-card-one-row gap-4 p-5">
        <DialogHeader>
          <DialogTitle>{editing ? W.edit : W.new}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-1.5">
          <label htmlFor="schedule-name" className="text-xs text-muted-foreground">
            {W.name}
          </label>
          <Input id="schedule-name" value={name} placeholder={W.named} onChange={(event) => setName(event.target.value)} />
        </div>
        {/* Home's composer at Home's width, its column's gutters taken back so it lines up with the rows above and below. */}
        <div className="home-composer -mx-6.5 -mb-3">
          <HomeDraft
            own={{
              draft,
              set: (change) => setDraft((now) => ({ ...now, ...change })),
              key: KEY,
              words: words.current,
              onWords: (next) => ((words.current = next), setError(carriesFiles(next) ? W.files : null)),
              onStart,
              held: words.current && carriesFiles(words.current) ? W.files : undefined,
              onLevel: setLevel,
              submit,
            }}
          />
        </div>
        {level === "ask" && (
          <p className="flex items-center gap-1.5 text-sm text-quiet-foreground">
            <HandRaised aria-hidden className="size-icon-md shrink-0 text-group-yellow" />
            {W.asks}
          </p>
        )}
        <WhenPicker value={picked} onChange={setPicked} />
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
