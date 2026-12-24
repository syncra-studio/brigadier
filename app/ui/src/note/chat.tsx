import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { SessionOfThread } from "../accounts/limit";
import { Button } from "../components/button";
import { COLUMN, PlusButton } from "../components/composer/composer";
import { type Draft } from "../components/composer/draft";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../components/menu";
import { holdRuns, releaseRuns, sideSource, useDaemonProjects, useDaemonStatus, usePicks, useRow, useRows } from "../daemon";
import { ArrowUp } from "../icons";
import { History } from "../icons/note";
import { ChatCompose } from "../icons/tab";
import { ago } from "../panel/words";
import { ArrivingBubbles, useArriving } from "../peers/live";
import { daemonRun, failure, SessionComposer } from "../session/composer";
import { MiniChat, MiniChatContext, type MiniChatState } from "../session/minichat";
import { asGroups } from "../session/model";
import { SentBubbles, useSending } from "../session/sent";
import { putBack } from "../session/side";
import { newId } from "../session/store";
import { HOME } from "../shell/tab-store";
import { Thread } from "../thread/thread";
import { pageAsks } from "../../../shared/app-card";
import { modelArgs, noteChatModel } from "../../../shared/notes";
import { choiceOf, type ModelChoice, type ModelGroup, type ModelRow } from "../../../shared/session/model";
import { runNote, useNotesProject } from "./run";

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
  const model = ready ? noteChatModel(project, projects, picks, rows ?? [], listed.groups) : null;
  return { model, loading: Boolean(daemon) && !ready };
}

/**
 * A note with its minichat floating at the bottom centre, shared with the Mockups tab (session/minichat.tsx), able to
 * read and write the note [D281]. `chat`: the note's, as Rust read it; until first use, no session is made on disk.
 * `at`: the project a tab's note is in when that isn't its owner's, whose folder its chats are made and listed in.
 */
export function NoteWithChat({
  owner,
  at = null,
  note,
  chat,
  active,
  offline,
  onChat,
  children,
}: {
  owner: string;
  at?: string | null;
  note: string;
  chat: string | null;
  active: boolean;
  offline: boolean;
  onChat: (id: string) => void;
  children: (ask: (draft: Draft) => void) => ReactNode;
}) {
  const [chatOpen, setChatOpen] = useState(false);
  const [reading, setReading] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  // A new chat's id while Rust makes it: its composer shows at once, sending once it's in.
  const [starting, setStarting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Asked for before the note had a chat: shown, and made once models are in.
  const [wanted, setWanted] = useState(false);
  const [focusComposer, setFocusComposer] = useState(0);
  const pendingThen = useRef<((chat: string) => void) | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  // Home's chat runs on what a new chat there starts on [D287]; out of its session's project, a note is Home's there,
  // its chat on the session's agent (falling back to the project's start model when needed).
  const of = at === null ? owner : HOME;
  const notesProject = useNotesProject(owner);
  const project = at ?? notesProject;
  const ownerRow = useRow(owner === HOME ? undefined : owner);
  const ownerModel = choiceOf(ownerRow as ModelRow | undefined);
  const needsStartModel = of === HOME && !ownerModel;
  const home = useStartModel(needsStartModel ? (project ?? "") : undefined);
  const model = ownerModel ?? home.model;
  const modelsLoading = needsStartModel && home.loading;
  const run = useCallback((args: string[]) => runNote(of, project || null, args), [of, project]);
  const projectArgs = of === HOME && project ? ["--project", project] : [];
  const pick = of !== HOME ? [] : model ? [...modelArgs(model), ...projectArgs] : null;

  // Closed, the chat shows only its composer, so what went wrong in one opens it.
  const fail = (why: string) => (setError(why), chat && setChatOpen(true));
  // `how`: a new chat, or an earlier one of the session's reopened here [D288]; `then`: given the chat's id once it's in.
  const open = (how?: "--new" | { reopen: string }, then?: (chat: string) => void) => {
    setWanted(true);
    setError(null);
    if (chat && !how) return then?.(chat);
    if (starting) return;
    // Reopening an earlier chat (`--open`) never needs a model pick; wait if models are still loading.
    const reopen = typeof how === "object";
    if (!reopen && !pick) {
      if (modelsLoading && !how) {
        if (then) pendingThen.current = then;
        return;
      }
      pendingThen.current = null;
      return void fail("Pick a model for the new chat first.");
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
      if (!reply.ok) return void fail(failure(reply));
      onChat(reply.chat);
      callback?.(reply.chat);
    });
  };

  // Asked for while models were still loading: made once they're in.
  useEffect(() => {
    if (wanted && !chat && !modelsLoading) open();
    // Only once models finish loading.
  }, [modelsLoading]); // eslint-disable-line react-hooks/exhaustive-deps

  const id = starting ?? chat;
  const miniState: MiniChatState = useMemo(
    () => ({
      open: chatOpen,
      reading,
      dismissed,
      onRead: setReading,
      onDismiss: (replyId) => (setDismissed(replyId), setReading(null)),
    }),
    [chatOpen, reading, dismissed],
  );

  const startAndFocus = () => {
    setFocusComposer((n) => n + 1);
    open();
  };

  const earlier = useEarlierChats(run, chat);
  const tools =
    earlier.length > 0 || chat ? (
      <>
        {earlier.length > 0 && <ChatHistory earlier={earlier} onOpen={(reopen) => open({ reopen })} />}
        {chat && (
          <button
            type="button"
            aria-label="New chat"
            title="New chat"
            onClick={() => {
              setFocusComposer((n) => n + 1);
              open("--new");
            }}
            className="tool-btn cursor-pointer focus-visible:focus-ring"
          >
            <ChatCompose />
          </button>
        )}
      </>
    ) : undefined;

  return (
    <div data-slot="note-with-chat" className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      {children((draft) => open(undefined, (chatId) => putBack(chatId, "", true, draft)))}
      <MiniChatContext.Provider value={miniState}>
        <MiniChat
          session={id ?? undefined}
          attached
          active={active}
          open={chatOpen}
          onOpenChange={setChatOpen}
          ignoreOutsideField={false}
          onFoldReply={() => setReading(null)}
          onToggle={() => {
            if (!id && !offline) open();
            setChatOpen((was) => !was);
          }}
          tools={tools}
        >
          {id ? (
            <ChatThread key={id} id={id} made={id === chat} active={active} offline={offline} error={error} focusTick={focusComposer} />
          ) : (
            <IdleNoteComposer error={error} offline={offline} onStart={startAndFocus} />
          )}
        </MiniChat>
      </MiniChatContext.Provider>
    </div>
  );
}

/** The composer shown before a note's chat has been created: matches the live minichat composer, making the chat on first click. */
function IdleNoteComposer({ error, offline, onStart }: { error: string | null; offline: boolean; onStart: () => void }) {
  return (
    <>
      <div data-slot="thread-empty" className="flex min-h-0 flex-1 flex-col items-center justify-center p-6 text-center text-sm text-quiet-foreground">
        Ask anything about this note.
      </div>
      <div className="w-full shrink-0 px-scrollbar pb-3">
        <div data-slot="composer" className={cx(COLUMN, "relative z-20 flex flex-col")}>
          {error && <ErrorLine size="sm" error={error} className="mb-2" />}
          <div
            data-slot="composer-card"
            onMouseDown={(event) => {
              event.preventDefault();
              if (!offline) onStart();
            }}
            className="relative flex w-full cursor-text flex-col gap-1 rounded-composer p-2 glass"
          >
            <div className="flex items-center gap-1">
              <PlusButton disabled={offline} onClick={onStart} />
              <button
                type="button"
                disabled={offline}
                onClick={onStart}
                className="flex h-control-sm min-w-0 flex-1 cursor-text items-center px-2 text-start text-sm text-placeholder focus-visible:focus-ring"
              >
                {offline ? "Reconnecting…" : "Ask about this note"}
              </button>
              <span aria-hidden className="flex size-control-sm shrink-0 items-center justify-center rounded-capsule bg-fill text-faint-foreground">
                <ArrowUp className="size-icon-md" />
              </span>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

/** The session's earlier side chats, newest first [D288]. */
function useEarlierChats(run: (args: string[]) => Promise<any>, id: string | null) {
  const rows = useRows();
  const [kept, setKept] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    void run(["chats"]).then((reply) => live && reply.ok && setKept(reply.chats));
    return () => {
      live = false;
    };
  }, [run, id]);
  return useMemo(() => (rows ?? []).filter((row) => row.id !== id && kept.includes(row.id)).toSorted((a, b) => b.updated - a.updated), [rows, id, kept]);
}

function ChatHistory({ earlier, onOpen }: { earlier: ReturnType<typeof useEarlierChats>; onOpen: (chat: string) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button type="button" aria-label="History" title="History" className="tool-btn cursor-pointer focus-visible:focus-ring">
            <History />
          </button>
        }
      />
      <DropdownMenuContent side="top" align="start" className="note-menu w-64">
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
 * The chat's thread over its composer, inside `.minichat`: followed live beside the session's own thread while its tab
 * is the one shown (`active`). `made`: Rust has made it; until then the composer alone, sending once it's in.
 */
function ChatThread({ id, made, active, offline, error, focusTick }: { id: string; made: boolean; active: boolean; offline: boolean; error: string | null; focusTick: number }) {
  const row = useRow(id);
  const source = useMemo(() => sideSource(id, made && active), [id, made, active]);
  const shown = useSyncExternalStore(source.subscribe, source.get);
  const failed = useSyncExternalStore(source.subscribe, source.error);
  const sending = useSending(id);
  const arriving = useArriving(id, source);
  const wrap = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!focusTick) return;
    const frame = requestAnimationFrame(() => wrap.current?.querySelector<HTMLElement>("[data-slot=composer-field] [contenteditable]")?.focus());
    return () => cancelAnimationFrame(frame);
  }, [focusTick]);

  return (
    <div ref={wrap} className="contents">
      <div className="flex min-h-0 flex-1 flex-col">
        {error && <ErrorLine size="sm" error={error} className="p-4" />}
        {made && failed && (
          <ErrorLine
            size="sm"
            error={failed === "not_found" ? "This chat isn't here any more." : `Couldn't load this chat: ${failed}`}
            className="p-4"
            actions={failed !== "not_found" && <Button size="sm" variant="ghost" onClick={source.retry}>Try again</Button>}
          />
        )}
        {/* Empty until it's in: marked so, the card stays short. */}
        {!(made && (failed || shown)) && (
          <div data-slot="thread-empty" className="flex min-h-0 flex-1 items-center justify-center p-6 text-center text-sm text-quiet-foreground">
            {!made && !error && "Ask anything about this note."}
          </div>
        )}
        {made && !failed && shown && (
          <SessionOfThread value={{ id, offline, asking: pageAsks(shown) }}>
            <Thread id={id} source={source} footer={(sending || arriving.length > 0) && <><SentBubbles id={id} source={source} /><ArrivingBubbles list={arriving} /></>} />
          </SessionOfThread>
        )}
      </div>
      <SessionComposer id={id} row={row} offline={offline} source={source} placeholder="Ask about this note" blocked={made ? undefined : "Starting…"} />
    </div>
  );
}
