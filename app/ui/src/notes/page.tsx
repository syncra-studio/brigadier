import { useEffect, useState } from "react";

import { type Row, useDaemon } from "../daemon";
import { NotesProject } from "../note/run";
import { asGroups } from "../session/model";
import { daemonRun } from "../session/composer";
import { NoteTab } from "../shell/note-tab";
import { HOME } from "../shell/tab-store";
import { NoNote } from "./nav";
import { deletedNotes, holdLeave, type OpenNote, openNote, ownNote } from "./route";
import { latestOf, type ModelChoice, type ModelGroup, startModel } from "../../../shared/session/model";

/** The Notes page's main area: the open note as its tab draws it, on its project's notes, or none open. */
/** What a note's chat starts on here, Home's draft not being drawn: the project's last session's, else the first it offers. */
function useStartModel(project: string | undefined): { model: ModelChoice | null; loading: boolean } {
  const { daemon, rows } = useDaemon();
  const [listed, setListed] = useState<{ project: string; groups: ModelGroup[] } | null>(null);
  useEffect(() => {
    if (!daemon || project === undefined) return;
    let live = true;
    const args = project ? ["models", "--project", project, "--older"] : ["models", "--older"];
    void daemonRun(args).then((reply) => {
      if (!live) return;
      setListed({ project, groups: reply.ok ? (asGroups(reply.groups) as ModelGroup[]) : [] });
    });
    return () => void (live = false);
  }, [daemon, project]);
  if (project === undefined) return { model: null, loading: false };
  const ready = listed?.project === project;
  const ran = (rows ?? []) as (Row & { backend: string; model?: string | null; effort?: string | null })[];
  const model = ready ? startModel(null, project ? (latestOf(ran, project) ?? undefined) : undefined, listed.groups, false) : null;
  return { model, loading: Boolean(daemon) && !ready };
}

export function NotesPage({ open: asked }: { open: OpenNote | null }) {
  const open = asked && !deletedNotes.has(asked.note) ? asked : null;
  const { model, loading } = useStartModel(open?.project);
  return (
    <main className="flex min-h-0 flex-1 flex-col">
      {/* The titlebar's row stays empty and drags the window, as on the Pull Requests page. */}
      <div className="app-drag -mt-tab-bar h-tab-bar shrink-0" />
      {open ? (
        <NotesProject.Provider value={{ project: open.project, model, modelsLoading: loading }}>
          <NoteTab
            key={`${open.project}/${open.note}`}
            owner={HOME}
            note={open.note}
            tabId=""
            active
            page={{ open: (note) => openNote({ project: open.project, note }), gone: () => openNote(), hold: holdLeave, own: ownNote }}
          />
        </NotesProject.Provider>
      ) : (
        <NoNote />
      )}
    </main>
  );
}
