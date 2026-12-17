import { useEffect, useState } from "react";

import { type Row, useDaemon, usePicks } from "../daemon";
import { NotesProject } from "../note/run";
import { asGroups } from "../session/model";
import { daemonRun } from "../session/composer";
import { NoteTab } from "../shell/note-tab";
import { HOME } from "../shell/tab-store";
import { cx } from "../components/cx";
import { NoNote, NotesList } from "./nav";
import { deletedNotes, holdLeave, type OpenNote, openNote, ownNote } from "./route";
import { latestOf, type ModelChoice, type ModelGroup, reconcileEffort, startModel } from "../../../shared/session/model";

/**
 * What a note's chat in `project` ("" none; undefined: no chat) starts on: the project's own model, else the last picked
 * there (Rust's), else its last session's, else the first it offers.
 */
export function useStartModel(project: string | undefined): { model: ModelChoice | null; loading: boolean } {
  const { daemon, rows, projects } = useDaemon();
  const picks = usePicks();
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
  const p = projects?.find((each) => each.id === project);
  const own = p?.default_agent && p.default_model ? { provider: p.default_agent, model: p.default_model, effort: p.default_effort ?? null } : null;
  const model = ready ? reconcileEffort(startModel(own ?? picks?.[project], latestOf(ran, project || null), listed.groups, false), listed.groups, () => false) : null;
  return { model, loading: Boolean(daemon) && !ready };
}

/** The Notes page: its list card, then the open note as its tab draws it, on its project's notes, or none open. */
export function NotesPage({ open: asked }: { open: OpenNote | null }) {
  const open = asked && !deletedNotes.has(asked.note) ? asked : null;
  const { model, loading } = useStartModel(open?.project);
  return (
    <>
      <NotesList open={open} />
      <main className={cx("page-card flex-1", !open && "@max-card-one-row:hidden")}>
        {open ? (
          <NotesProject.Provider value={{ project: open.project, model, modelsLoading: loading }}>
            <NoteTab
              // Moved to another project, it stays as it is, its cursor and Undo kept.
              key={open.note}
              owner={HOME}
              note={open.note}
              tabId=""
              active
              page={{ open: (note, project = open.project) => openNote({ project, note }), gone: () => openNote(), hold: holdLeave, own: ownNote }}
            />
          </NotesProject.Provider>
        ) : (
          <NoNote />
        )}
      </main>
    </>
  );
}
