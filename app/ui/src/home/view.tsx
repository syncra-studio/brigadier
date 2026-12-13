import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from "react";

import type { PickerUsage } from "../accounts/usage-menu";
import { Button } from "../components/button";
import { SharedComposer } from "../components/composer/composer";
import { type Draft, isEmpty, plainText } from "../components/composer/draft";
import { ComposerField, type ComposerFieldHandle } from "../components/composer/field";
import type { ModelChoice, ModelGroup } from "../components/composer/model-picker";
import { ModelPill } from "../components/composer/model-pill";
import { ChipContext, ComposerChip } from "../components/composer/chip";
import { NoticeRow, RailItem } from "../components/composer/rail";
import { SendButton } from "../components/composer/send-button";
import { showToast } from "../components/toast";
import { openThread } from "../daemon";
import { store } from "../onboarding/api";
import { IntroMark } from "../onboarding/mark";
import { daemonRun } from "../session/composer";
import { draftOf, flushDraft, freshDraft, type Given, givenRefused, HOME_DRAFT, onGiven } from "../session/draft";
import { usePutBack } from "../session/side";
import { useComposerCommands } from "../session/commands";
import { payload, useComposerFiles } from "../session/files";
import { VoiceInput } from "../session/voice";
import { type RepoState } from "./branch";
import { type DraftProject, type WorkIn } from "./pills";
import { WherePicker } from "./where";
import { OVERNIGHT } from "../sessions/overnight";
import { OvernightMoon, OvernightPill } from "../sessions/overnight-parts";
import { COMPOSER_WORDS } from "../../../shared/session/composer";
import { HOME_WORDS } from "../../../shared/words";
import type { When } from "../../../shared/schedules";
import { ScheduleChip } from "../scheduled/chip";

/** Inside ⌘K's bar (New session): the composer alone, `end` after its field. */
export const InBar = createContext<{ end: ReactNode } | null>(null);
export const barOpen = store(false);

type HomeProps = {
  /** A PR's review chat not started yet: its composer alone, in the floating review chat [D162 D237]. */
  review?: string;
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
  /** Whether the new worktree brings the checked-out branch's uncommitted work; `onCarry` only while it may. */
  carry?: boolean;
  onCarry?: (on: boolean) => void;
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
  /** Each agent's account and usage, for the model picker's account row. */
  usageFor?: (provider: string) => PickerUsage;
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
  /** Home's Schedule beside the moon: the draft as a schedule, `done` once it's made, which empties the field. */
  onSchedule?: (text: string, parts: string | undefined, when: When, done: () => void) => void;
  /** A draft of its own in a form (New schedule): the composer alone, no Send; the form's button calls this. */
  submit?: { current: (() => void) | null };
};

/**
 * Home: a new session's draft [D161]. The old app's hero ("What should we build in {project}?", the name a
 * picker) under the intro's mark, over one slim field and the line under it: where it runs (project, Work in, branch
 * in one picker), the level, the model. With no project it starts a chat. Nothing is made until Send. What needs saying goes on the
 * rail, never under the card, so the composer doesn't move [D388].
 */
export function HomeView(props: HomeProps) {
  const { projects, project, offline } = props;
  const bar = useContext(InBar);
  const [empty, setEmpty] = useState(() => !props.initial || isEmpty(props.initial));
  // Why a new chat from here was refused, once its words are back [C65].
  const [refused, setRefused] = useState<Given | null>(() => (props.draft ? givenRefused(props.draft) : null));
  const noModel = props.groups !== null && !props.model;
  const noWorktree = project && props.workIn === "existing" && !props.worktree;
  const holder = project ? props.localHolder : undefined;
  const blocked = offline ? COMPOSER_WORDS.reconnecting : !projects ? "Loading your projects…" : project && props.leaving ? `${project.name} is being removed` : props.accountBlocked ?? (!props.model ? HOME_WORDS.pickModel : noWorktree ? "Pick a worktree first" : holder ? "Start in a new worktree" : undefined);
  const field = useRef<ComposerFieldHandle>(null);
  // The hero's mark runs on its own clock from the moment Home shows.
  const [markClock] = useState(() => {
    const start = performance.now();
    return () => (performance.now() - start) / 1000;
  });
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
  const send = (parts: Draft["parts"], when?: When) => {
    const tiles = files.tiles();
    if (isEmpty({ parts, attachmentIds: tiles })) return;
    // Said in a toast: text under the composer would move it [D388].
    const waits = blocked ?? files.hold(parts);
    if (waits) return void showToast(waits);
    setRefused(null);
    // Emptied as it goes: the commander's bar stays up a moment, and its tiles leaving would save its words back.
    if (!when) return void (props.onSend(plainText(parts).trim(), payload(parts, tiles)), props.submit || (field.current?.set([]), setEmpty(true)), files.sent());
    props.onSchedule?.(plainText(parts).trim(), payload(parts, tiles), when, () => (field.current?.set([]), setEmpty(true), files.sent()));
  };
  useEffect(() => void (props.submit && (props.submit.current = () => send(field.current?.parts() ?? []))));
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
  // Two windows on the same Home share its draft: leaving one saves what was typed there, and the other takes it on coming to the front.
  useEffect(() => {
    const key = props.draft;
    if (bar || key === undefined) return;
    const save = () => void flushDraft(daemonRun, key, true);
    const take = () =>
      void freshDraft(daemonRun, key).then((now) => {
        if (!now || JSON.stringify(now.parts) === JSON.stringify(field.current?.parts())) return;
        field.current?.set(now.parts);
        setEmpty(isEmpty(now));
      });
    addEventListener("blur", save);
    addEventListener("focus", take);
    return () => (removeEventListener("blur", save), removeEventListener("focus", take));
  }, [props.draft]);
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
  const where = (
    <div className={projects ? "flex min-w-0" : "invisible flex min-w-0"}>
      <WherePicker place={props.submit ? "form" : bar ? "bar" : "home"} projects={projects ?? []} value={project} onProject={props.onProject} onAdd={props.onAddProject} onNone={props.onNoProject} workIn={props.workIn} onWorkIn={props.onWorkIn} repo={props.repo} base={props.base} worktree={props.worktree} worktreeName={props.worktreeName} onBase={props.onBase} onWorktree={props.onWorktree} carry={props.carry} onCarry={props.onCarry} />
    </div>
  );
  // Home's and the bar's: one slim field, the moon in it, where and how under it. A review chat keeps the full card.
  const slim = !props.review;
  const night = props.level && props.onOvernight && (slim ? <OvernightMoon on={props.overnight === true} onChange={props.onOvernight} /> : <OvernightPill on={props.overnight === true} onChange={props.onOvernight} />);
  const chip = props.onSchedule && <ScheduleChip enabled={!empty} onSchedule={(when) => send(field.current?.parts() ?? [], when)} />;
  const modelPill = pickerModel && (
    <span className="flex min-w-0 items-center">
      <ModelPill groups={props.groups ?? []} value={pickerModel} onChange={props.onModel} onSetUp={props.onSetUp} asksSwitch={false} disabled={modelDisabled} asked={chooseAsked} usageFor={props.usageFor} />
    </span>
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
        </>
      }
      onDragOver={files.onDragOver}
      onDrop={files.onDrop}
      tiles={files.tilesRow}
      plus={extras.plus}
      level={slim ? undefined : <>{props.level}{night}</>}
      status={slim ? <>{night}{chip}</> : undefined}
      model={slim ? undefined : modelPill}
      line={slim && (
        <div className="flex min-w-0 items-center gap-1 px-1 pt-1.5">
          {where}
          {props.level}
          <span className="flex-1" />
          {modelPill}
        </div>
      )}
      voice={<VoiceInput empty={empty && files.tileIds.length === 0} onText={(text) => field.current?.type(text)} onSend={!props.submit && (blocked ?? files.hold(typed.current)) === undefined ? () => send(field.current?.parts() ?? []) : undefined} />}
      send={!props.submit && <SendButton empty={empty && files.tileIds.length === 0} running={false} canStop={false} blocked={blocked ?? files.hold(typed.current)} onSend={() => send(field.current?.parts() ?? [])} onStop={() => {}} />}
    >
      {/* In the bar, its row: the field, then the hint and esc. */}
      <div className={bar ? "flex items-center gap-3" : "contents"}>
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
  if (props.review || bar || props.submit) return composer;
  return (
    <div className="scroll-gutter-both flex min-h-0 flex-1 flex-col overflow-y-auto">
      {/* The hero, its mark beside one line, the composer under it as the page's one glass bar, together in the page's upper part: a quarter of the room above them, the rest below. */}
      <div className="flex min-h-fit flex-1 flex-col items-center gap-6 px-4 py-8">
        <span aria-hidden className="-mb-6 flex-1" />
        <h1 className="flex items-center justify-center gap-3 text-center font-display text-hero font-normal tracking-hero select-none">
          <IntroMark clock={markClock} settled={false} loop still={matchMedia("(prefers-reduced-motion: reduce)").matches} className="size-9.5 shrink-0 overflow-visible text-foreground" />
          {HOME_WORDS.greeting(new Date().getHours())}
        </h1>
        <div className="home-composer -mb-3 w-full">{composer}</div>
        <span aria-hidden className="-mt-6 flex-3" />
      </div>
    </div>
  );
}
