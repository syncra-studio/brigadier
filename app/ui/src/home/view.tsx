import { createContext, type ReactNode, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";

import type { PickerUsage } from "../accounts/usage-menu";
import { Button } from "../components/button";
import { PillDivider, SharedComposer } from "../components/composer/composer";
import { type Draft, EMPTY_DRAFT, isEmpty, plainText } from "../components/composer/draft";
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
import { draftOf, type Given, givenRefused, HOME_DRAFT, onGiven } from "../session/draft";
import { usePutBack } from "../session/side";
import { useComposerCommands } from "../session/commands";
import { payload, useComposerFiles } from "../session/files";
import { VoiceInput } from "../session/voice";
import { type RepoState } from "./branch";
import { type DraftProject, type WorkIn } from "./pills";
import { QuickButtons } from "./quick-buttons";
import { WherePicker } from "./where";
import { OVERNIGHT } from "../sessions/overnight";
import { OvernightMoon, OvernightPill } from "../sessions/overnight-parts";
import { COMPOSER_WORDS } from "../../../shared/session/composer";
import { HOME_WORDS } from "../../../shared/words";
import { ScheduleChip, type Timing } from "../scheduled/chip";

/** Inside ⌘T's New chat bar: the composer alone, `end` before its buttons. */
export const InBar = createContext<{ end: ReactNode } | null>(null);
export const barOpen = store(false);

export type HomeProps = {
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
  /** A form's No checkout, and whether it's picked. */
  scratch?: boolean;
  onScratch?: () => void;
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
  /** Why Send is drawn off for the agent or model: `accountBlocked` and no model, steady while they're read again. */
  sendHeld?: string;
  accountWarning?: string;
  /** The permission level pill, 1t's LevelPicker, mounted by the caller. */
  level?: ReactNode;
  /** That level is Ask. */
  asks?: boolean;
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
  onSchedule?: (text: string, parts: string | undefined, timing: Timing, done: () => void) => void;
  /** The branch a schedule's runs start from, which its popover says. */
  scheduleFrom?: string | null;
  /** A draft of its own in a form (New schedule): the composer alone, no Send; the form's button calls this. */
  submit?: { current: (() => void) | null };
  /** That form's composer whole, with its Send and the line under it. */
  full?: boolean;
  /** The rest of that form, under the composer: it draws where the runs work, the model and the level as rows of its own. */
  below?: (draft: FormDraft) => ReactNode;
};

/** What a form's rows pick from: the draft, the model it would start on, and `asked`, up when a notice asks for another agent. */
export type FormDraft = HomeProps & { pickerModel: ModelChoice | null; modelDisabled: boolean; asked: number };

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
  const blockedBy = (agent: string | undefined) => offline ? COMPOSER_WORDS.reconnecting : !projects ? "Loading your projects…" : project && props.leaving ? `${project.name} is being removed` : agent ?? (noWorktree ? "Pick a worktree first" : holder ? "Start in a new worktree" : undefined);
  const blocked = blockedBy(props.accountBlocked ?? (props.model ? undefined : HOME_WORDS.pickModel));
  const field = useRef<ComposerFieldHandle>(null);
  // The hero's mark runs on its own clock from the moment Home shows.
  const [markClock] = useState(() => {
    const start = performance.now();
    return () => (performance.now() - start) / 1000;
  });
  const modelDisabled = offline || props.groups === null;
  const [chooseAsked, setChooseAsked] = useState(0);
  const pickerProvider = props.pickerProvider ?? props.groups?.[0]?.provider;
  // While another project's models are read, the level and model last shown hold their places (the model's off), so nothing jumps.
  const shown = useRef({ level: props.level, model: props.model });
  if (props.groups !== null) shown.current = { level: props.level, model: props.model };
  const level = props.groups === null ? shown.current.level : props.level;
  const pickerModel = props.model ?? (pickerProvider ? { provider: pickerProvider, model: "", effort: null } : props.groups === null ? shown.current.model : null);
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
  const send = (parts: Draft["parts"], when?: Timing) => {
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
  const at = useRef(props.draft);
  useEffect(() => (bar ? (barOpen.set(true), () => barOpen.set(false)) : undefined), []);
  useEffect(() => (bar || !covered || props.draft === undefined ? undefined : () => {
    const now = draftOf(at.current!);
    if (!now || JSON.stringify(now.parts) === JSON.stringify(typed.current)) return;
    field.current?.set(now.parts);
    setEmpty(isEmpty(now));
  }), [covered]);
  // Another draft (another project picked): its words in the field, Home and its pickers staying as they are. After a
  // restart each draft is Rust's alone: it comes back unless something was typed first.
  useLayoutEffect(() => {
    const mine = props.draft;
    if (at.current !== mine) {
      at.current = mine;
      const now = props.initial ?? EMPTY_DRAFT;
      typed.current = now.parts;
      field.current?.set(now.parts);
      setEmpty(isEmpty(now));
      setRefused(mine ? givenRefused(mine) : null);
    }
    if (props.initial?.attachmentIds.length) files.restore(props.initial.attachmentIds);
    void props.loadDraft?.().then((saved) => {
      const now = field.current;
      if (!saved || !now || at.current !== mine || !isEmpty({ parts: now.parts(), attachmentIds: [] })) return;
      now.set(saved.parts);
      files.restore(saved.attachmentIds);
      setEmpty(false);
    });
  }, [props.draft]);
  const sendOff = blockedBy(props.sendHeld) ?? files.hold(typed.current);
  const setUp = props.groups?.find((group) => group.unavailable);
  // Hidden, not absent, while the projects load: it holds its place and never reads "Choose project" by mistake.
  const where = (
    <div className={projects ? "flex min-w-0" : "invisible flex min-w-0"}>
      <WherePicker place={bar ? "bar" : props.full ? "schedule" : "home"} projects={projects ?? []} value={project} onProject={props.onProject} onAdd={props.onAddProject} onNone={props.onNoProject} workIn={props.workIn} onWorkIn={props.onWorkIn} repo={props.repo} base={props.base} worktree={props.worktree} worktreeName={props.worktreeName} onBase={props.onBase} onWorktree={props.onWorktree} carry={props.carry} onCarry={props.onCarry} />
    </div>
  );
  // Home's and the bar's: one slim field, the moon in it, where and how under it. A review chat keeps the full card.
  const slim = !props.review;
  const night = level && props.onOvernight && (slim ? <OvernightMoon on={props.overnight === true} onChange={props.onOvernight} /> : <OvernightPill on={props.overnight === true} onChange={props.onOvernight} />);
  const chip = props.onSchedule && <ScheduleChip enabled={!empty} from={props.scheduleFrom} onSchedule={(timing) => send(field.current?.parts() ?? [], timing)} />;
  const modelPill = pickerModel && (
    <span className="flex min-w-0 items-center">
      <ModelPill groups={props.groups ?? []} value={pickerModel} onChange={props.onModel} onSetUp={props.onSetUp} asksSwitch={false} disabled={modelDisabled} asked={chooseAsked} usageFor={props.usageFor} />
    </span>
  );
  const composer = (
    <SharedComposer
      // One at a time, the most pressing: there's room for one over the card without covering the greeting.
      rail={
        <>
          {refused ? (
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
          ) : props.modelError || props.accountWarning ? (
            <RailItem label="Notices">
              <ul aria-live="polite">
                <NoticeRow level={props.modelError ? "error" : "warning"} action={props.accountWarning && !modelDisabled && pickerModel && (
                  <Button variant="link-blue" size={null} onClick={() => setChooseAsked((n) => n + 1)}>Choose agent</Button>
                )}>
                  {props.modelError ?? props.accountWarning ?? ""}
                </NoticeRow>
              </ul>
            </RailItem>
          ) : noModel ? (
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
          ) : holder && (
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
                  works in the local checkout. Start this chat in a new worktree.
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
      level={slim ? undefined : <>{level}{night}</>}
      status={slim ? <>{bar && <span className="flex items-center gap-3 pe-2">{bar.end}</span>}{night}{chip}{(night || chip) && <PillDivider />}</> : undefined}
      model={slim ? undefined : modelPill}
      line={slim && (!props.submit || props.full) && (
        <div className="flex min-w-0 items-center gap-1 px-1 pt-1.5">
          {where}
          {level}
          <span className="flex-1" />
          {modelPill}
        </div>
      )}
      voice={<VoiceInput empty={empty && files.tileIds.length === 0} onText={(text) => field.current?.type(text)} onSend={(!props.submit || props.full) && sendOff === undefined ? () => send(field.current?.parts() ?? []) : undefined} />}
      send={(!props.submit || props.full) && <SendButton empty={empty && files.tileIds.length === 0} running={false} canStop={false} blocked={sendOff} onSend={() => send(field.current?.parts() ?? [])} onStop={() => {}} />}
    >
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
          // The draft's own words, set as another project's draft came in: nothing typed, nothing to keep or warm.
          if (JSON.stringify(parts) === JSON.stringify(typed.current)) return;
          typed.current = parts;
          setEmpty(isEmpty({ parts, attachmentIds: [] }));
          props.onDraft?.({ parts, attachmentIds: files.tileIds });
        }}
        onSubmit={() => send(field.current?.parts() ?? [])}
      />
    </SharedComposer>
  );
  // A review chat's draft is the floating review chat's composer alone, its header saying whose PR [D237].
  if (props.review || bar) return composer;
  if (props.below)
    return (
      <>
        {/* Its column's gutters taken back, so it lines up with the rows below. */}
        <div className="home-composer -mx-6.5 -mb-3">{composer}</div>
        {props.below({ ...props, pickerModel, modelDisabled, asked: chooseAsked })}
      </>
    );
  return (
    <div className="scroll-gutter-both flex min-h-0 flex-1 flex-col overflow-y-auto">
      {/* The hero, its mark beside one line, the composer under it as the page's one glass bar, together in the page's upper part: a share of the page above them, never of the room they leave, so the composer only grows down. */}
      <div className="flex min-h-0 flex-1 flex-col items-center gap-6 px-4 py-8">
        <span aria-hidden className="-mb-6 shrink-0 basis-1/5" />
        <h1 className="mb-4 flex items-center justify-center gap-3 text-center font-display text-hero font-normal tracking-hero select-none">
          <IntroMark clock={markClock} settled={false} loop still={matchMedia("(prefers-reduced-motion: reduce)").matches} className="size-9.5 shrink-0 overflow-visible text-foreground" />
          {HOME_WORDS.greeting(new Date().getHours())}
        </h1>
        <div className="home-composer -mb-3 w-full">{composer}</div>
        <QuickButtons />
      </div>
    </div>
  );
}
