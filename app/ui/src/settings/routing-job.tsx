import { type ComponentType, useState } from "react";

import { CODE_ID, IMAGES_ID, isBuiltIn, type Job, JOB_TEMPLATES, MAX_JOB_FOR, MAX_JOB_INSTRUCTIONS, MAX_JOB_NAME, REVIEW_ID } from "../../../shared/routing";
import { Button } from "../components/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/dialog";
import { ErrorLine } from "../components/error-line";
import { Input } from "../components/input";
import { Textarea } from "../components/textarea";
import { Bolt, Code, type IconProps, ImageSquare, MagnifyingGlassSearch, ShieldExclamation, Shuffle, Sparkle } from "../icons";

/** Built-in jobs keep their icon by stable id; custom jobs get Sparkle. */
const ICONS: Readonly<Record<string, ComponentType<IconProps>>> = {
  orchestrate: Shuffle,
  [CODE_ID]: Code,
  debug: MagnifyingGlassSearch,
  quick: Bolt,
  [REVIEW_ID]: ShieldExclamation,
  [IMAGES_ID]: ImageSquare,
};
export const iconOf = (id: string) => (Object.hasOwn(ICONS, id) && ICONS[id]) || Sparkle;

export type Words = { name: string; for: string; instructions: string };
type Props = {
  /** The job whose words these are; null for a new one. */
  job: Job | null;
  /** Words typed before, whose save failed. */
  typed?: Words;
  taken: (name: string, except?: string) => boolean;
  onDone: (words?: Words) => void;
  onDelete: () => void;
};

/** A job's words: a new one's, with ready-made starts, or one there is. */
export function JobDialog({ open, ...props }: Props & { open: boolean }) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && props.onDone()}>
      <DialogContent frame="project-dialog max-w-project-dialog gap-5 overflow-y-auto p-5">
        <JobForm {...props} />
      </DialogContent>
    </Dialog>
  );
}

function JobForm({ job, typed: before, taken, onDone, onDelete }: Props) {
  const [typed, setTyped] = useState<Words>(before ?? { name: job?.name ?? "", for: job?.for ?? "", instructions: job?.instructions ?? "" });
  const fixed = job !== null && isBuiltIn(job);
  const clash = !fixed && taken(typed.name, job?.id);
  const ready = typed.name.trim() && typed.for.trim() && !clash;
  return (
    <form
      data-slot="job-editor"
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) onDone({ name: typed.name.trim(), for: typed.for.trim(), instructions: typed.instructions });
      }}
    >
      <DialogHeader>
        <DialogTitle>{job ? job.name : "New job"}</DialogTitle>
        <DialogDescription>{job ? "What this job is for, and what its agents should keep in mind." : "A kind of work of your own. Start from one of these, or write it."}</DialogDescription>
      </DialogHeader>
      {!job && (
        <div className="flex flex-wrap gap-1.5">
          {JOB_TEMPLATES.filter((each) => !taken(each.name)).map((each) => (
            <Button key={each.name} variant="soft" size="sm" aria-pressed={typed.name === each.name} onClick={() => setTyped({ ...typed, ...each })}>
              {each.name}
            </Button>
          ))}
        </div>
      )}
      {!fixed && (
        <label className="flex flex-col gap-1.5">
          <span className="text-xs text-quiet-foreground">Name</span>
          <Input autoFocus={!job} maxLength={MAX_JOB_NAME} placeholder="iPhone app" value={typed.name} onValueChange={(name) => setTyped({ ...typed, name })} />
          <ErrorLine error={clash ? "Another job has this name." : null} />
        </label>
      )}
      <label className="flex flex-col gap-1.5">
        <span className="text-xs text-quiet-foreground">What it's for</span>
        <Input maxLength={MAX_JOB_FOR} placeholder="Screens and builds for the phone app" value={typed.for} onValueChange={(line) => setTyped({ ...typed, for: line })} />
      </label>
      <label className="flex flex-col gap-1.5">
        <span className="text-xs text-quiet-foreground">Instructions, if you have any</span>
        <Textarea maxLength={MAX_JOB_INSTRUCTIONS} placeholder="Check every screen in dark and light" value={typed.instructions} onChange={(event) => setTyped({ ...typed, instructions: event.target.value })} />
      </label>
      <DialogFooter>
        {job && !fixed && (
          <Button variant="soft-destructive" className="me-auto" onClick={onDelete}>
            Delete job
          </Button>
        )}
        <Button variant="ghost" onClick={() => onDone()}>
          Cancel
        </Button>
        <Button type="submit" disabled={!ready}>
          {job ? "Save" : "Add job"}
        </Button>
      </DialogFooter>
    </form>
  );
}
