import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from "react";

import { UsageRing } from "../accounts/usage-ring";
import { Button } from "../components/button";
import { SharedComposer } from "../components/composer/composer";
import { type Draft, isEmpty, plainText } from "../components/composer/draft";
import { ComposerField, type ComposerFieldHandle } from "../components/composer/field";
import type { ModelChoice, ModelGroup, PickerProps } from "../components/composer/model-picker";
import { ModelPill } from "../components/composer/model-pill";
import { ChipContext, ComposerChip } from "../components/composer/chip";
import { NoticeRow, RailItem } from "../components/composer/rail";
import { SendButton } from "../components/composer/send-button";
import { showToast } from "../components/toast";
import { openThread } from "../daemon";
import { store } from "../onboarding/api";
import { BrigadierMark } from "../onboarding/mark";
import { daemonRun } from "../session/composer";
import { draftOf, type Given, givenRefused, HOME_DRAFT, onGiven } from "../session/draft";
import { usePutBack } from "../session/side";
import { useComposerCommands } from "../session/commands";
import { payload, useComposerFiles } from "../session/files";
import { VoiceInput } from "../session/voice";
import { BranchPicker, type RepoState } from "./branch";
import { HomeDiscover } from "./discover";
import { type DraftProject, ProjectPicker, RepoCount, UtilityBar, type WorkIn, WorkInPicker } from "./pills";
import { OVERNIGHT } from "../sessions/overnight";
import { nightLook } from "../sessions/overnight-parts";
import { COMPOSER_WORDS } from "../../../shared/session/composer";
import { HOME_WORDS } from "../../../shared/words";

/** "Good morning" from five until noon, "Good afternoon" until six, else "Good evening" (the old app's). */
function greeting(now: number): string {
  const hour = new Date(now).getHours();
  return hour < 5 || hour >= 18 ? "Good evening" : hour < 12 ? "Good morning" : "Good afternoon";
}

/** The hour's greeting, kept current while it shows. */
function useGreeting(on: boolean): string {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!on) return;
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, [on]);
  return greeting(now);
}

/** Inside ⌘K's bar (New session): the composer alone, `lead` and `end` either side of its field, the project's pills in its footer. */
export const InBar = createContext<{ lead: ReactNode; end: ReactNode } | null>(null);
const barOpen = store(false);

export type HomeProps = {
  /** A PR's review chat not started yet: its composer alone, in the floating review chat [D162 D237]. */
  review?: string;
  /** The name onboarding asked for; no greeting without one. */
  name: string;
  /** undefined while the projects load. */
  projects: readonly DraftProject[] | undefined;
  project: DraftProject | null;
  onProject: (id: string) => void;
  /** Opens Add project, on a typed folder if any. */
  onAddProject: (path: string) => void;
  /** "Don't work in a project": the draft becomes a chat [D388]. */
  onNoProject: () => void;
  workIn: WorkIn;
  onWorkIn: (next: WorkIn) => void;
  /** The session already in the project's own folder, Rust's: Local checkout waits for a worktree [D306]. */
  localHolder?: { id: string; title: string };
  /** The project's branches and worktrees. */
  repo: RepoState;
  /** The base branch picked here; null: the checked-out one [D392]. */
  base: string | null;
  onBase: (branch: string) => void;
  /** The existing worktree picked here; `worktreeName`, a chat's own worktree's name [D152]. */
  worktree: string | null;
  worktreeName?: string;
  onWorktree: (path: string) => void;
  /** null while the first list loads. */
  groups: ModelGroup[] | null;
  model: ModelChoice | null;
  onModel: (choice: ModelChoice) => void;
  onSetUp?: (provider: string) => void;
  /** Why the models can't be listed. */
  modelError?: string | null;
  accountPicker?: PickerProps["accountPicker"];
  usageAccount?: string;
  pickerProvider?: string;
  accountBlocked?: string;
  accountWarning?: string;
  /** The permission level pill, 1t's LevelPicker, mounted by the caller. */
  level?: ReactNode;
  /** Overnight picked for the session it starts. */
  overnight?: boolean;
  onOvernight?: (on: boolean) => void;
  offline: boolean;
  /** The project's Remove is on its way: nothing starts in it till that settles. */
  leaving?: boolean;
  /** Whose words and files these are. */
  draft?: string;
  /** The draft's text as last left. */
  initial?: Draft;
  onDraft?: (draft: Draft) => void;
  /** The words Rust kept across a restart, if any. */
  loadDraft?: () => Promise<Draft | null>;
  /** `parts`: the draft as Rust takes it, when it holds more than words [D109]. */
  onSend: (text: string, parts?: string) => void;
  /** Changed to put the cursor back in the field (⌘N on Home). */
  focus?: number;
  /** True when the user has few sessions yet, so Home shows its dismissible starter cards. */
  fresh?: boolean;
};

/**
 * Home: a new session's draft [D161]. The old app's hero ("What should we build in {project}?", the name a
 * picker) over the composer, whose rail holds the project, Work in and branch pills [D160, D388]; the model pill
 * sits in its footer. With no project it starts a chat. Nothing is made until Send. What needs saying goes on the
 * rail, never under the card, so the composer doesn't move [D388].
 */
export function HomeView(props: HomeProps) {
  const { name, projects, project, offline } = props;
  const bar = useContext(InBar);
  const salutation = useGreeting(Boolean(name));
  const [empty, setEmpty] = useState(() => !props.initial || isEmpty(props.initial));
  // Why a new chat from here was refused, once its words are back [C65].
  const [refused, setRefused] = useState<Given | null>(() => (props.draft ? givenRefused(props.draft) : null));
  const noModel = props.groups !== null && !props.model;
  const noWorktree = project && props.workIn === "existing" && !props.worktree;
  const holder = project ? props.localHolder : undefined;
  const blocked = offline ? COMPOSER_WORDS.reconnecting : !projects ? "Loading your projects…" : project && props.leaving ? `${project.name} is being removed` : props.accountBlocked ?? (!props.model ? HOME_WORDS.pickModel : noWorktree ? "Pick a worktree first" : holder ? "Start in a new worktree" : undefined);
  const field = useRef<ComposerFieldHandle>(null);
  const modelDisabled = offline || props.groups === null;
  const [chooseAsked, setChooseAsked] = useState(0);
  const pickerProvider = props.pickerProvider ?? props.groups?.[0]?.provider;
  const pickerModel = props.model ?? (pickerProvider ? { provider: pickerProvider, model: "", effort: null } : null);
  // What the field last reported, for drawing: reading the field mid-draw flushes its update into the draw (React error 520).
  const typed = useRef(props.initial?.parts ?? []);
  const model = props.groups?.find((group) => group.provider === props.model?.provider)?.models.find((each) => each.id === props.model?.model);
  const files = useComposerFiles({ owner: HOME_DRAFT, draft: props.draft, run: daemonRun, field, backend: props.model?.provider, project: project?.id, images: model?.images !== false, onTiles: (tiles) => props.onDraft?.({ parts: field.current?.parts() ?? [], attachmentIds: tiles }) });
  // Asked once the project and model are known, and again once the project is trusted, whose folder it then reads [D178].
  const extras = useComposerCommands({ owner: HOME_DRAFT, run: daemonRun, field, backend: !projects ? undefined : noModel ? null : props.model?.provider, project: project?.id, extra: props.onOvernight ? [{ ...OVERNIGHT, run: () => props.onOvernight!(!props.overnight) }] : [], fresh: project?.trusted, onFiles: (picked) => picked.forEach((file) => files.attach(crypto.randomUUID(), file, false)) });
  // Put in from elsewhere (a note's selection), above what's typed, as a session's composer takes it.
  usePutBack(HOME_DRAFT, (message, above, draft) => {
    const now = above ? (field.current?.parts() ?? []) : [];
    const back = draft?.parts ?? [message];
    field.current?.set(isEmpty({ parts: now, attachmentIds: [] }) ? back : [...back, "\n\n", ...now]);
    if (draft) files.restore(draft.attachmentIds);
    setEmpty(isEmpty({ parts: back, attachmentIds: draft?.attachmentIds ?? [] }));
    field.current?.focus();
  });
  // A new chat Rust gave back goes above what's typed since, never over it, with its files, as a session's composer takes it [D363].
  useEffect(() =>
    props.draft === undefined
      ? undefined
      : onGiven(props.draft, (back) => {
          const now = field.current?.parts() ?? [];
          const parts = isEmpty({ parts: now, attachmentIds: [] }) ? back.parts : [...back.parts, "\n\n", ...now];
          field.current?.set(parts);
          files.restore(back.attachmentIds);
          setEmpty(isEmpty({ parts, attachmentIds: back.attachmentIds }));
          if (back.error) setRefused(back);
          return { parts, attachmentIds: [...new Set([...back.attachmentIds, ...files.tileIds])] };
        }),
  );
  const send = (parts: Draft["parts"]) => {
    const tiles = files.tiles();
    if (isEmpty({ parts, attachmentIds: tiles })) return;
    // Said in a toast: text under the composer would move it [D388].
    const waits = blocked ?? files.hold(parts);
    if (waits) return void showToast(waits);
    setRefused(null);
    props.onSend(plainText(parts).trim(), payload(parts, tiles));
    files.sent();
  };
  // In the bar, a frame on: the dialog puts focus back on itself as the search field leaves.
  useEffect(() => void (bar ? requestAnimationFrame(() => field.current?.focus()) : field.current?.focus()), [props.focus]);
  // The bar's composer types into the draft Home may show behind it: Home takes it as the bar closes, as setting a field focuses it.
  const covered = barOpen.use();
  useEffect(() => (bar ? (barOpen.set(true), () => barOpen.set(false)) : undefined), []);
  useEffect(() => (bar || !covered || props.draft === undefined ? undefined : () => {
    const now = draftOf(props.draft!);
    if (!now || JSON.stringify(now.parts) === JSON.stringify(typed.current)) return;
    field.current?.set(now.parts);
    setEmpty(isEmpty(now));
  }), [covered]);
  // After a restart the draft is Rust's alone: it comes back unless something was typed first.
  useEffect(() => {
    if (props.initial?.attachmentIds.length) files.restore(props.initial.attachmentIds);
    void props.loadDraft?.().then((saved) => {
      const now = field.current;
      if (!saved || !now || !isEmpty({ parts: now.parts(), attachmentIds: [] })) return;
      now.set(saved.parts);
      files.restore(saved.attachmentIds);
      setEmpty(false);
    });
  }, []);
  const setUp = props.groups?.find((group) => group.unavailable);
  // Hidden, not absent, while the projects load: it holds its place and never reads "Choose project" by mistake.
  const utility = (
    <UtilityBar className={projects ? undefined : "invisible"}>
      <ProjectPicker projects={projects ?? []} value={project} onChange={props.onProject} onAdd={props.onAddProject} onNone={props.onNoProject} />
      {project?.kind === "folder" && project.folder && <RepoCount folder={project.folder} />}
      {project && project.kind !== "folder" && (
        <>
          <WorkInPicker value={props.workIn} onChange={props.onWorkIn} repo={project.name} />
          <BranchPicker workIn={props.workIn} repo={props.repo} name={project.name} base={props.base} worktree={props.worktree} worktreeName={props.worktreeName} onBase={props.onBase} onWorktree={props.onWorktree} />
        </>
      )}
    </UtilityBar>
  );
  const composer = (
    <SharedComposer
      rail={
        <>
          {refused && (
            <RailItem label="Notices">
              <ul aria-live="polite">
                {/* PROPOSED (C65) */}
                <NoticeRow
                  level="error"
                  onDismiss={() => setRefused(null)}
                  // No account it could start on: Sign in goes to Providers [C36].
                  action={
                    refused.signIn && (
                      <a href="#settings/providers" className="rounded-control text-link hover:text-link-hover focus-visible:focus-ring">
                        Sign in
                      </a>
                    )
                  }
                >{`${HOME_WORDS.couldntStart} ${refused.error}`}</NoticeRow>
              </ul>
            </RailItem>
          )}
          {(props.modelError || props.accountWarning) && (
            <RailItem label="Notices">
              <ul aria-live="polite">
                <NoticeRow level={props.modelError ? "error" : "warning"} action={props.accountWarning && !modelDisabled && pickerModel && (
                  <Button variant="link-blue" size={null} onClick={() => setChooseAsked((n) => n + 1)}>Choose agent</Button>
                )}>
                  {props.modelError ?? props.accountWarning ?? ""}
                </NoticeRow>
              </ul>
            </RailItem>
          )}
          {!props.modelError && !props.accountWarning && noModel && (
            <RailItem label="Notices">
              <ul aria-live="polite">
                <NoticeRow
                  level="info"
                  action={
                    setUp &&
                    props.onSetUp && (
                      <Button variant="link-blue" size={null} onClick={() => props.onSetUp?.(setUp.provider)}>
                        Set up {setUp.label}
                      </Button>
                    )
                  }
                >
                  {HOME_WORDS.noModel}
                </NoticeRow>
              </ul>
            </RailItem>
          )}
          {holder && (
            <RailItem label="Notices">
              <ul aria-live="polite">
                <NoticeRow
                  level="warning"
                  subject={
                    <ChipContext value={{ onOpen: (_, id) => openThread(id), commands: new Map() }}>
                      <ComposerChip chip={{ kind: "mention", type: "chat", id: holder.id, label: holder.title }} />
                    </ChipContext>
                  }
                  action={
                    <Button variant="link-blue" size={null} onClick={() => props.onWorkIn("worktree")}>
                      New worktree
                    </Button>
                  }
                >
                  works in the local checkout. Start this session in a new worktree.
                </NoticeRow>
              </ul>
            </RailItem>
          )}
          <RailItem label="Composer utility bar" shown={!props.review && !bar}>
            {utility}
          </RailItem>
        </>
      }
      onDragOver={files.onDragOver}
      onDrop={files.onDrop}
      look={nightLook(props.overnight === true)}
      tiles={files.tilesRow}
      plus={bar ? <>{utility}{extras.plus}</> : extras.plus}
      level={props.level}
      model={
        pickerModel && (
          <span className="flex min-w-0 items-center">
            <UsageRing provider={pickerModel.provider} model={pickerModel.model} account={props.usageAccount} />
            <ModelPill groups={props.groups ?? []} value={pickerModel} onChange={props.onModel} onSetUp={props.onSetUp} asksSwitch={false} disabled={modelDisabled} asked={chooseAsked} accountPicker={props.accountPicker} />
          </span>
        )
      }
      voice={<VoiceInput empty={empty && files.tileIds.length === 0} onText={(text) => field.current?.type(text)} onSend={(blocked ?? files.hold(typed.current)) === undefined ? () => send(field.current?.parts() ?? []) : undefined} />}
      send={<SendButton empty={empty && files.tileIds.length === 0} running={false} canStop={false} blocked={blocked ?? files.hold(typed.current)} onSend={() => send(field.current?.parts() ?? [])} onStop={() => {}} />}
    >
      {/* In the bar, its row: the mode's icon, the field, then the hint and esc. */}
      <div className={bar ? "flex items-center gap-3" : "contents"}>
        {bar?.lead}
        <ComposerField
          ref={field}
          initial={props.initial}
          placeholder={props.review ? "Ask about this pull request" : props.overnight ? "What should be done by morning?" : bar ? (project ? `${HOME_WORDS.buildIn} ${project.name}?` : HOME_WORDS.build) : COMPOSER_WORDS.placeholder}
          autoFocus
          attachments={files.attachments}
          onAttach={files.attach}
          mentions={files.mentions}
          commands={extras.commands}
          onOpen={extras.onOpen}
          onChange={(parts) => {
            typed.current = parts;
            setEmpty(isEmpty({ parts, attachmentIds: [] }));
            props.onDraft?.({ parts, attachmentIds: files.tileIds });
          }}
          onSubmit={() => send(field.current?.parts() ?? [])}
        />
        {bar?.end}
      </div>
    </SharedComposer>
  );
  // A review chat's draft is the floating review chat's composer alone, its header saying whose PR [D237].
  if (props.review || bar) return composer;
  return (
    <div className="home-tint scroll-gutter-both flex min-h-0 flex-1 flex-col overflow-y-auto">
      {/* The hero, the composer under it as the page's one glass bar, then the starter pills, centred together. */}
      <div className="flex min-h-fit flex-1 flex-col items-center justify-center gap-6 px-4 py-8">
        <div className="flex flex-col items-center gap-5 select-none">
          <BrigadierMark spinOnHover className="hero-mark size-14 text-foreground opacity-60 hover:opacity-100" />
          {name && (
            <p className="-mb-3 text-center text-base text-muted-foreground">
              {salutation}, {name}
            </p>
          )}
          <h1 className="text-center font-display text-hero font-normal tracking-hero">
            {project && projects ? (
              <>
                {HOME_WORDS.buildIn}{" "}
                <ProjectPicker heading projects={projects} value={project} onChange={props.onProject} onAdd={props.onAddProject} onNone={props.onNoProject} />?
              </>
            ) : (
              HOME_WORDS.build
            )}
          </h1>
        </div>
        <div className="home-composer -mb-3 w-full">{composer}</div>
        <HomeDiscover
          fresh={Boolean(props.fresh)}
          onTry={(prompt) => {
            field.current?.set([prompt]);
            setEmpty(false);
            field.current?.focus();
          }}
        />
      </div>
    </div>
  );
}
