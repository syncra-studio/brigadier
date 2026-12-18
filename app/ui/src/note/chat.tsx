import { type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { SessionOfThread } from "../accounts/limit";
import { Button } from "../components/button";
import { TooltipIconButton } from "../components/icon-button";
import { ErrorLine } from "../components/error-line";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../components/menu";
import { holdRuns, releaseRuns, type Row, sideSource, useDaemonProjects, useDaemonStatus, usePicks, useRow, useRows } from "../daemon";
import { asGroups } from "../session/model";
import { choiceOf, latestOf, type ModelChoice, type ModelGroup, type ModelRow, reconcileEffort, startModel } from "../../../shared/session/model";
import { History } from "../icons/note";
import { ago } from "../panel/words";
import { HOME } from "../shell/tab-store";
import { useStored } from "../sidebar/sidebar";
import { NotesProject, runNote, useNotesProject } from "./run";
import { NOTE_WORDS } from "../../../shared/notes";
import { ChatCompose } from "../icons/tab";
import { ArrivingBubbles, useArriving } from "../peers/live";
import { daemonRun, failure, SessionComposer } from "../session/composer";
import { ChatDock, type DockLook } from "../session/dock";
import { SentBubbles, useSending } from "../session/sent";
import { newId } from "../session/store";
import { putBack } from "../session/side";
import type { Draft } from "../components/composer/draft";
import { Thread } from "../thread/thread";

/**
 * What a note's chat in `project` ("" none; undefined: no chat) starts on: the project's own model, else the last picked
 * there (Rust's), else its last session's, else the first it offers.
 */
export function useStartModel(project: string | undefined): { model: ModelChoice | null; loading: boolean } {
  const { daemon } = useDaemonStatus();
  const rows = useRows();
  const projects = useDaemonProjects();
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

/**
 * A note with its chat floating over it, as the Pull Requests page's review chat [D237], able to read and write the
 * note [D281]. `chat`: the note's, as Rust read it; until it has one the chat is a round button, and Rust makes it on
 * first use. A note on Home has one too, on the new chat's picked agent, and it comes into the session with it [D287].
 * `at`: the project a tab's note is in when that isn't its owner's, whose folder its chats are made and listed in.
 */
export function NoteWithChat({ owner, at = null, note, chat, active, offline, onChat, children }: { owner: string; at?: string | null; note: string; chat: string | null; active: boolean; offline: boolean; onChat: (id: string) => void; children: (ask: (draft: Draft) => void) => ReactNode }) {
  const [kept, setLook] = useStored<DockLook>("notes.dock", "compact");
  // A new chat's id while Rust makes it: its composer shows at once, sending once it's in.
  const [starting, setStarting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Asked for before the note had a chat: shown, and made once models are in.
  const [wanted, setWanted] = useState(false);
  const pendingThen = useRef<((chat: string) => void) | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  // Home's chat runs on what a new chat there starts on [D287]; on the Notes page, on its project's.
  // Out of its session's project, a note is Home's there, its chat on the session's agent.
  const of = at === null ? owner : HOME;
  const page = useContext(NotesProject);
  const notesProject = useNotesProject(owner);
  const project = at ?? notesProject;
  const home = useStartModel(owner === HOME && !page ? (project ?? "") : undefined);
  const ownerRow = useRow(owner === HOME ? undefined : owner);
  const model = page ? page.model : owner === HOME ? home.model : choiceOf(ownerRow as ModelRow | undefined);
  const modelsLoading = Boolean(owner === HOME && (page ? page.modelsLoading : home.loading));
  const run = useCallback((args: string[]) => runNote(of, project || null, args), [of, project]);
  const projectArgs = of === HOME && project ? ["--project", project] : [];
  const pick = of !== HOME ? [] : model ? ["--backend", model.provider, "--model", model.model, ...(model.effort ? ["--effort", model.effort] : []), ...projectArgs] : null;
  // `how`: a new chat, or an earlier one of the session's reopened here [D288]; `then`: given the chat's id once it's in.
  const open = (how?: "--new" | { reopen: string }, then?: (chat: string) => void) => {
    setWanted(true);
    setError(null);
    if (kept === "minimised") setLook("compact");
    if (chat && !how) return then?.(chat);
    if (starting) return;
    // Reopening an earlier chat (`--open`) never needs a model pick; wait if models are still loading on `#notes`.
    const reopen = typeof how === "object";
    if (!reopen && !pick) {
      if (modelsLoading && !how) {
        if (then) pendingThen.current = then;
        return;
      }
      pendingThen.current = null;
      return setError("Pick a model for the new chat first.");
    }
    const callback = then ?? pendingThen.current ?? undefined;
    pendingThen.current = null;
    const id = reopen ? how.reopen : newId();
    // A reopened chat replaces the one shown once Rust has it, so it never shows empty.
    // Its composer's own commands wait till Rust has made it.
    if (!reopen) (holdRuns(id), setStarting(id));
    const args = reopen ? [id, "--open", ...projectArgs] : [id, ...(how ? [how] : []), ...(pick ?? [])];
    void daemonRun(["note", of, "chat", note, ...args]).then((reply) => {
      if (!reopen) releaseRuns(id, !reply.ok);
      if (!live.current) return;
      setStarting(null);
      if (!reply.ok) return setError(failure(reply));
      onChat(reply.chat);
      callback?.(reply.chat);
    });
  };
  // Asked for while models were still loading on `#notes`: made once they're in.
  useEffect(() => {
    if (wanted && !chat && !modelsLoading) open();
    // Only once models finish loading.
  }, [modelsLoading]); // eslint-disable-line react-hooks/exhaustive-deps
  const id = starting ?? chat;
  const row = useRow(id ?? undefined);
  const source = useMemo(() => (chat ? sideSource(chat, active) : undefined), [chat, active]);
  return (
    <div data-slot="note-with-chat" className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      {children((draft) => open(undefined, (id) => putBack(id, "", true, draft)))}
      <ChatDock
        chat={starting ? undefined : (chat ?? undefined)}
        title={row?.title || NOTE_WORDS.chat}
        kept={[id || wanted || error ? kept : "minimised", setLook]}
        source={source}
        onRestore={() => open()}
        actions={
          <>
            <ChatHistory run={run} id={chat} onOpen={(reopen) => open({ reopen })} />
            <TooltipIconButton tooltip="New chat" look="round" onClick={() => open("--new")}>
              <ChatCompose />
            </TooltipIconButton>
          </>
        }
      >
        {error ? <ErrorLine size="sm" error={error} className="p-4" /> : id && <ChatThread key={id} id={id} made={id === chat} active={active} offline={offline} />}
      </ChatDock>
    </div>
  );
}

/** The session's earlier side chats, newest first, each reopened here; shown only when there are some [D288]. */
function ChatHistory({ run, id, onOpen }: { run: (args: string[]) => Promise<any>; id: string | null; onOpen: (chat: string) => void }) {
  const rows = useRows();
  const [kept, setKept] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    void run(["chats"]).then((reply) => live && reply.ok && setKept(reply.chats));
    return () => {
      live = false;
    };
  }, [run, id]);
  const earlier = (rows ?? []).filter((row) => row.id !== id && kept.includes(row.id)).toSorted((a, b) => b.updated - a.updated);
  if (earlier.length === 0) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<TooltipIconButton tooltip="History" look="round" />}>
        <History />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="note-menu w-64">
        {earlier.map((row) => (
          <DropdownMenuItem key={row.id} className="note-menu-item" onClick={() => onOpen(row.id)}>
            <span className="min-w-0 flex-1 truncate">{row.title || "Chat"}</span>
            <span className="shrink-0 text-xs text-muted-foreground">{ago(row.updated, Date.now())}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The chat's thread over its composer, as the dock lays the review chat's out: followed live beside the session's own
 * thread while its tab is the one shown (`active`). `made`: Rust has made it; until then the composer alone, sending
 * once it's in.
 */
function ChatThread({ id, made, active, offline }: { id: string; made: boolean; active: boolean; offline: boolean }) {
  const row = useRow(id);
  const source = useMemo(() => sideSource(id, made && active), [id, made, active]);
  const shown = useSyncExternalStore(source.subscribe, source.get);
  const failed = useSyncExternalStore(source.subscribe, source.error);
  // A message on its way shows under the thread until Rust's has it, as the session's does.
  const sending = useSending(id);
  const arriving = useArriving(id, source);
  return (
    <>
      <div className="min-h-0 flex-1 px-4 pt-4">
        {made && failed && (
          <ErrorLine
            size="sm"
            error={failed === "not_found" ? "This chat isn't here any more." : `Couldn't load this chat: ${failed}`}
            actions={failed !== "not_found" && <Button size="sm" variant="ghost" onClick={source.retry}>Try again</Button>}
          />
        )}
        {made && !failed && shown && (
          <SessionOfThread value={{ id, offline }}>
            <Thread id={id} source={source} footer={(sending || arriving.length > 0) && <><SentBubbles id={id} source={source} /><ArrivingBubbles list={arriving} /></>} />
          </SessionOfThread>
        )}
      </div>
      <SessionComposer id={id} row={row} offline={offline} source={source} placeholder="Ask about this note" blocked={made ? undefined : "Starting…"} />
    </>
  );
}
