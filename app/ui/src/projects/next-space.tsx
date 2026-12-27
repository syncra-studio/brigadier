import { useState } from "react";

import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { homeProject, newSession } from "../home/start";
import { Folder } from "../icons";
import { AskIdentity } from "../onboarding/source-panes";
import { BrandMark } from "../settings/plugins-marks";
import { ProjectBadge } from "../sidebar/row";
import { ADD_WORDS } from "../../../shared/projects";
import { type Candidate, dropAdd, retryAdd, useTask } from "./adding";
import type { Shown } from "./projects";
import type { GitIdentity } from "./store";

/* Pieces of adding a project the sheet doesn't hold: a candidate's mark and an add's strip. */

/** A candidate's 16 mark: a folder, GitHub's, or its own badge. */
export function CandidateIcon({ candidate }: { candidate: Candidate }) {
  if (candidate.project) return <ProjectBadge id={candidate.project.id} name={candidate.project.name} icon={candidate.project.icon} colour={candidate.project.colour} size="size-4 text-badge" />;
  if (candidate.kind === "github" || candidate.kind === "clone") return <BrandMark brand="github" className="size-icon-sm shrink-0 text-faint-foreground" />;
  return <Folder className="size-icon-sm shrink-0 text-faint-foreground" />;
}

/** Under a project's group while it's being added: what it's doing, git's name and email when it asks, or why it failed with Retry and Remove. */
export function AddStrip({ project }: { project: Shown }) {
  const task = useTask(project.id);
  const [who, setWho] = useState<GitIdentity | null>(null);
  const [busy, setBusy] = useState(false);
  /** Runs it again, the keyboard back in Home's composer while Home is on it: what was pressed goes. */
  const again = (given?: GitIdentity) => {
    if (homeProject() === project.id && !window.location.hash) newSession(project.id);
    return retryAdd(project.id, given);
  };
  if (task && (task.ask || task.error || project.pending)) {
    const ask = who ?? task.ask;
    return (
      <div data-add-strip className="flex shrink-0 flex-col gap-2 px-2 pb-1.5">
        {!task.error && !task.ask && (
          <>
            <p className="text-xs text-faint-foreground">{task.doing}</p>
            <span aria-hidden className="h-0.5 animate-pulse rounded-capsule bg-progress motion-reduce:animate-none" />
          </>
        )}
        {ask && !task.error && (
          <form className="contents" onSubmit={(event) => (event.preventDefault(), setBusy(true), void again(ask).finally(() => setBusy(false)))}>
            <AskIdentity who={ask} onChange={setWho} busy={busy} />
            <button
              type="submit"
              disabled={busy || !ask.name.trim() || !ask.email.trim()}
              className="new-project-go h-7 cursor-pointer rounded-control text-xs font-semibold"
            >
              {ADD_WORDS.add}
            </button>
          </form>
        )}
        {task.error && (
          <>
            <ErrorLine error={task.error} className="text-xs" />
            <div className="flex gap-1.5">
              <button type="button" className="new-project-go h-7 flex-1 cursor-pointer rounded-control text-xs font-semibold" onClick={() => void again()}>
                {ADD_WORDS.retry}
              </button>
              <button type="button" data-alt className="new-project-go h-7 flex-1 cursor-pointer rounded-control text-xs font-semibold" onClick={() => dropAdd(project.id)}>
                {ADD_WORDS.remove}
              </button>
            </div>
          </>
        )}
      </div>
    );
  }
  return null;
}
