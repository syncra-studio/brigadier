import { useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";

import type { ModelChoice, ModelGroup } from "../components/composer/model-picker";
import type { PermissionLevel } from "../components/composer/pickers";
import { Button } from "../components/button";
import { useAccounts } from "../accounts/api";
import { accountChoices, accountId, effectiveAccount, hasRoom, providerHasRoom } from "../../../shared/accounts";
import type { PickerUsage } from "../accounts/usage-menu";
import { ErrorLine } from "../components/error-line";
import { UserBubble } from "../components/thread/message";
import { launching, pendingSetup } from "../../../shared/lines";
import { STARTING_CONVERSATION } from "../../../shared/session/turn";
import { SetupRow } from "../components/thread/setup";
import { WorkHeader, WorkingLine } from "../components/thread/work";
import { threadSource, useDaemonProjects, useOnline, useRows } from "../daemon";
import { errorText, run, useAgents } from "../onboarding/api";
import { setProject, useProjects } from "../projects/projects";
import { savedWorkIn, type WorkIn, workInPick } from "../../../shared/projects";
import { carries } from "../../../shared/rows";
import { showToast } from "../components/toast";
import { openAddProject } from "../projects/store";
import { daemonRun } from "../session/composer";
import { type Draft, EMPTY_DRAFT } from "../components/composer/draft";
import { draftOf, keepDraft, loadDraft } from "../session/draft";
import { LevelPicker } from "../session/level";
import { asGroups, levelsOf } from "../session/model";
import { choiceOf, latestOf, listedAs, type ModelRow, startModel } from "../../../shared/session/model";
import { readRouting } from "../settings/routing";
import { SetUpAgentDialog } from "../session/set-up";
import { discard, draftKey, type HomeDraft as DraftState, pickHomeProject, retry, setHomeDraft, start, startArgs, useHomeDraft, useHomeProject, useStarting } from "./start";
import { scheduleDraft } from "../scheduled/chip";
import { useRepo } from "./branch";
import { barOpen, type HomeProps, HomeView, InBar } from "./view";
import { SCHEDULE_WORDS } from "../../../shared/scheduled";
import { HOME_WORDS } from "../../../shared/words";
import { dropWarm, warmFor } from "./warm";
import { prName } from "../pull-requests/route";
import { useReviewProject } from "../pull-requests/review";

/** A `models --project` group: the agent's levels, the one a new session there starts on, and whether it's held. */
type LevelGroup = ModelGroup & { levels: PermissionLevel[]; level: PermissionLevel | null; held: boolean };

/** A draft of its own (New schedule's): its state and words kept by its form, its start handed back as arguments, nothing of Home's touched. */
export type OwnDraft = {
  draft: DraftState;
  set: (change: Partial<DraftState>) => void;
  key: string;
  words?: Draft;
  onWords: (words: Draft) => void;
  onStart: (args: string[]) => void;
  /** Why its send is held, as the composer holds Home's. */
  held?: string;
  /** The rest of the form, under its composer, with what the draft holds to pick from. */
  below: NonNullable<HomeProps["below"]>;
  submit: { current: (() => void) | null };
};

/** What a row tells of the model its session last ran on (1q's fold). */
type Ran = Pick<ModelRow, "project" | "sent" | "backend" | "model" | "effort" | "picked">;

/** Each model's name by "agent/id", as lists came: finds a pick under the id another login lists the same model by. */
const seenNames = new Map<string, string>();
/** The login each pick was made on, as its list named it: one another login doesn't offer gives way to its start model. */
const pickedOn = new WeakMap<ModelChoice, string | null | undefined>();

/**
 * Home's draft on Rust's data [D161], a project's or Chats'. The model: the one picked here, else the project's last session's, else the first an agent offers there,
 * one on this computer first; only a model the list still has counts [D129].
 */
export function HomeDraft({ review, own: mine }: { /** A PR's review chat, its own whatever the bar does to the shared draft. */ review?: string; own?: OwnDraft }) {
  const daemon = useOnline();
  const rows = useRows();
  const savedProjects = useDaemonProjects();
  const projects = useProjects()?.filter((each) => !each.pending);
  const shared = useHomeDraft();
  // The review only from its own prop: Home stays mounted under a PR's sheet and must not take the review's look [D162].
  const draft = mine ? mine.draft : { ...shared, review };
  const set = mine?.set ?? setHomeDraft;
  const { agents: accounts, switchAgents, switchAccounts } = useAccounts();
  const allowAccountSwitch = switchAccounts !== false || switchAgents === true;
  const allowAgentSwitch = switchAgents === true;
  const now = Date.now();
  const starting = useStarting();
  const key = mine?.key ?? draftKey(draft);
  const ran: Ran[] = [
    ...((rows ?? []) as Ran[]),
    ...[...starting.values()]
      .filter((entry) => entry.model && !entry.fork && !rows?.some((row) => row.id === entry.id))
      .map((entry) => ({ project: entry.project, sent: entry.sent ?? Date.now(), backend: entry.model!.provider, model: entry.model!.model, effort: entry.model!.effort })),
  ];
  // A PR's review chat is in the project of its repository when there's one, else in none, the agent reading it through gh [D162 D198].
  const home = useHomeProject();
  const reviewIn = useReviewProject(draft.review);
  const project = mine || draft.review ? (projects?.find((each) => each.id === (mine ? draft.project : reviewIn)) ?? null) : home;

  const [listed, setListed] = useState<{ key: string; project: string | undefined; groups: LevelGroup[]; fresh: string[] } | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [setUp, setSetUp] = useState<string | null>(null);
  const asked = useRef(0);
  const id = project?.id;
  // A folder of repos has no placement: each chat works in its own folder and claims copies there [D494].
  const once = draft.once?.project === project?.id ? draft.once : undefined;
  // A review reads the local checkout, or a worktree from it while a session holds it.
  const held = (place: string) => rows?.some((row) => row.project === place && row.local && !row.archived);
  const read = useRepo(id, Boolean(daemon));
  // A schedule's runs start from the repository's default branch, not the one checked out as it's made.
  const repo = mine && read.info?.default ? { ...read, info: { ...read.info, current: read.info.default } } : read;
  // The project's saved place, Existing worktree's gone from it once read: New worktree.
  const saved = savedWorkIn(project, repo.info?.worktrees);
  const waiting = !once && id !== undefined && draft.existing === id;
  const scratch = id !== undefined && draft.scratch === id;
  const workIn = draft.review ? (id && held(id) ? "worktree" : "local") : mine || project?.kind === "folder" ? "worktree" : once || waiting ? "existing" : saved.workIn;
  const trusted = savedProjects?.find((each) => each.id === id)?.trusted;
  const globalPicks = (accounts ?? []).map((agent) => [agent.name, effectiveAccount(agent, undefined, now, allowAccountSwitch)]);
  const listKey = JSON.stringify([id, trusted, project?.default_agent, project?.default_account, draft.accounts, globalPicks]);
  const spot = draft.spot?.project === id ? draft.spot : undefined;
  const known = <T,>(picked: string | undefined, list: T[] | undefined, same: (each: T) => boolean) => (picked && (!list || list.some(same)) ? picked : null);
  // A pick the repository no longer has falls back; until it's read, the pick stands.
  const base = known(spot?.base, repo.info && [...repo.info.branches, ...(repo.info.upstreams ?? [])], (each) => each === spot?.base);
  // The checked-out branch's uncommitted work, brought into the new worktree when asked (off by default).
  const [carry, setCarry] = useState(false);
  const carryShown = workIn === "worktree" && !draft.review && !mine && carries(repo.info, base);
  // A session's own worktree isn't one Home offers, so its one-off is taken as it is [D152].
  const worktree = once?.worktree ?? (waiting ? null : saved.worktree);
  /** A place picked here is the project's own from now on, shown at once [D30]. */
  const saveWorkIn = (next: WorkIn, path?: string) => {
    if (!project) return;
    const pick = workInPick(project, repo.info?.worktrees, next, path);
    setHomeDraft({ once: undefined, existing: pick ? undefined : project.id });
    if (!pick) return;
    setProject(project, pick.change, ["--work-in", pick.arg]).catch((cause) => showToast(`Couldn't save where ${project.name}'s chats work: ${errorText(cause)}`, { tone: "error" }));
  };
  const groups = listed?.key === listKey ? listed.groups : null;
  groups?.forEach((group) => group.models.forEach((each) => seenNames.set(`${group.provider}/${each.id}`, each.name)));
  // Each agent's group is fresh once its own check returns [D201]; one not listed (turned off) has none to wait for.
  const freshOf = (provider: string | undefined) => listed?.key === listKey && provider !== undefined
    && (listed.fresh.includes(provider) || !listed.groups.some((each) => each.provider === provider));
  const load = () => {
    const mine = ++asked.current;
    setListError(null);
    const land = (reply: Record<string, any>, agent?: string) => {
      if (mine !== asked.current) return;
      const got = asGroups(reply.groups) as LevelGroup[];
      setListed((was) => {
        const now = was?.key === listKey ? was : null;
        // Cache fills an empty picker and says which agents are listed; a group already shown stays till its own check.
        if (!agent) return { key: listKey, project: id, groups: got.map((each) => now?.groups.find((was) => was.provider === each.provider) ?? each), fresh: now?.fresh ?? [] };
        // One agent's fresh check takes its group's place; the others stay as they are.
        const shown = now?.groups ?? [];
        const groups = shown.some((each) => each.provider === agent) ? shown.flatMap((each) => (each.provider === agent ? got : [each])) : [...shown, ...got];
        return { key: listKey, project: id, groups, fresh: [...(now?.fresh ?? []), agent] };
      });
    };
    const models = id ? ["models", "--project", id, "--older"] : ["models", "--older"];
    if (draft.accounts && Object.keys(draft.accounts).length) models.push("--accounts", JSON.stringify(draft.accounts));
    const failed = (cause: unknown) => mine === asked.current && setListError(errorText(cause));
    // Each agent its own check, so one slow agent never holds up another's models [D201].
    run(models).then((reply) => {
      land(reply);
      const agents = (asGroups(reply.groups) as LevelGroup[]).map((each) => each.provider);
      Promise.all(agents.map((agent) => run([...models, "--fresh", "--agent", agent]).then((reply) => land(reply, agent)))).then(
        // A new model list changes the table's lines, and the read keeps each model's name for one renamed later.
        () => readRouting().catch(() => {}),
        failed,
      );
    }, failed);
  };
  // Leaving Home or changing active accounts ends the chat opened while typing there [D202].
  useEffect(() => (mine ? undefined : dropWarm), [listKey]);
  useEffect(() => {
    if (daemon) load();
    return () => { asked.current++; };
  }, [daemon, listKey]);
  // An agent, its models or the default level changed in the Settings window: listed again at once.
  useEffect(() => {
    if (!daemon) return;
    const changed = (event: StorageEvent) => (event.key === "agentChanged" || event.key === "settingsSaved" && event.newValue?.includes("default_level")) && load();
    addEventListener("storage", changed);
    return () => removeEventListener("storage", changed);
  }, [daemon, listKey]);
  // Signed in or installed some other way meanwhile (a terminal): it shows when the window comes back, the list kept meanwhile.
  const missing = groups?.some((group) => group.unavailable);
  useEffect(() => {
    if (!missing || !daemon) return;
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, [missing, daemon, listKey]);

  const last = latestOf(ran, id ?? null);
  const lastChoice = last ? choiceOf(last as ModelRow) : null;
  const accountFor = (provider: string) => {
    const raw = project?.default_agent === provider ? project?.default_account ?? undefined : undefined;
    if (raw === undefined || !allowAccountSwitch) return raw;
    const own = accounts?.find((each) => each.name === provider);
    const matched = own?.accounts?.list.find((each) => each.id === accountId(own, raw));
    return matched && !hasRoom(matched, now) ? undefined : raw;
  };
  const normAccount = (provider: string, acc: string | null | undefined) =>
    acc == null ? acc : accountId(accounts?.find((each) => each.name === provider), acc);
  const pinned = draft.pickedModel ?? null;
  const pinnedGroup = groups?.find((each) => each.provider === pinned?.provider);
  const asListed = listedAs(pinned, groups, seenNames);
  // A pick made on another login (switched here, or routed) that this one doesn't offer, even by name, gives way to its start model; one picked on this login stays and says so.
  const gone = Boolean(pinned && pickedOn.has(pinned) && normAccount(pinned.provider, pickedOn.get(pinned)) !== normAccount(pinned.provider, pinnedGroup?.account) && freshOf(pinned.provider)
    && pinnedGroup && !pinnedGroup.unavailable && !pinnedGroup.models.some((each) => each.id === asListed?.model));
  const picked = gone ? (startModel(null, undefined, [pinnedGroup!], true) ?? asListed) : asListed;
  const availableProvider = allowAgentSwitch && accounts?.length ? (provider: string) => providerHasRoom(accounts.find((each) => each.name === provider), now) : undefined;
  const projectDefault = picked || (availableProvider && project?.default_agent && !availableProvider(project.default_agent)) ? undefined : project?.default_agent;
  const preferred = projectDefault ?? picked?.provider ?? lastChoice?.provider;
  const fixed = projectDefault != null || (preferred !== undefined && (draft.accounts?.[preferred] ?? accountFor(preferred)) !== undefined);
  const offered = fixed ? groups?.filter((each) => each.provider === preferred) : groups;
  // The project's own model and effort, until one is picked here; one no longer listed falls back as before.
  const own: ModelChoice | null = projectDefault && project?.default_model ? { provider: projectDefault, model: project.default_model, effort: project.default_effort ?? null } : null;
  const candidate = own ?? (!fixed || picked?.provider === preferred ? picked : null);
  // Only every offered agent's own check can disprove a fallback; an explicit pick stays until changed [D129].
  const fresh = Boolean(offered?.length && offered.every((each) => freshOf(each.provider)));
  const selected = picked
    ? picked
    : startModel(candidate, !fixed || lastChoice?.provider === preferred ? last : undefined, offered, fresh, seenNames, availableProvider)
      ?? (fixed ? candidate : null);
  const listedModel = groups?.find((group) => group.provider === selected?.provider)?.models.find((model) => model.id === selected?.model);
  const model = selected && freshOf(selected.provider) && listedModel && selected.effort && !listedModel.efforts.includes(selected.effort)
    ? { ...selected, effort: listedModel.defaultEffort ?? null }
    : selected;
  // Sync resolved model for Note chat only; never overwrites `pickedModel`.
  const same = (a: ModelChoice | null | undefined, b: ModelChoice | null | undefined) => a === b || Boolean(a && b && a.provider === b.provider && a.model === b.model && a.effort === b.effort && a.fast === b.fast);
  // Only the composer whose draft is shown writes it: Home behind the bar, or under a PR's review draft, would undo it each render, a loop.
  // A PR's review chat never writes it, for the same reason.
  const inBar = useContext(InBar);
  const behind = (barOpen.use() && !inBar) || shared.review !== review;
  useEffect(() => {
    if (!mine && !review && !behind && !same(model, draft.model)) setHomeDraft({ model });
  }, [behind, model, draft.model]);
  // The model's agent's levels here; a pick it can't take, or any while held, falls back to Rust's start default [D166, D187, D239].
  const agent = groups?.find((group) => group.provider === model?.provider);
  const provider = model?.provider ?? preferred;
  const providerAccounts = accounts?.find((each) => each.name === provider && each.accounts);
  const override = provider ? draft.accounts?.[provider] : undefined;
  const projectAccount = provider ? accountFor(provider) : undefined;
  const choices = providerAccounts ? accountChoices(providerAccounts) : [];
  const showAccount = Boolean(provider && (choices.length > 1 || override !== undefined || projectAccount !== undefined));
  // Only a login picked here or the project's is sent: else Rust starts it on the one in use then, by usage.
  const chosen = showAccount ? (override ?? projectAccount) : undefined;
  // Keep the provider rail mounted when an account changes. Models from the previous account can't be picked.
  const pickerGroups = (groups ?? (listed?.project === id ? listed?.groups : null))?.map((group) => {
    const wanted = draft.accounts?.[group.provider] ?? accountFor(group.provider)
      ?? effectiveAccount(accounts?.find((each) => each.name === group.provider), undefined, now, allowAccountSwitch);
    if (!freshOf(group.provider) && wanted !== undefined && (normAccount(group.provider, wanted) !== normAccount(group.provider, group.account) || (!group.unavailable && !group.models.length))) {
      return { ...group, models: [], loading: true };
    }
    return group;
  }) ?? null;
  // The picker's account row for each agent browsed: Automatic starts on Rust's prediction for the model picked here,
  // which a limit of its own can send elsewhere [D182]; a login picked here reloads its agent's models.
  const usageFor = (each: string): PickerUsage => {
    const own = accounts?.find((item) => item.name === each && item.accounts);
    const picked = draft.accounts?.[each];
    const fromProject = accountFor(each);
    const options = own ? accountChoices(own) : [];
    const inherited = fromProject ?? effectiveAccount(own, each === model?.provider ? model.model : undefined, now, allowAccountSwitch) ?? (picked === undefined ? groups?.find((group) => group.provider === each)?.account : undefined);
    const list = options.length > 1 || picked !== undefined || fromProject !== undefined;
    return {
      // The computer's own login ("") is drawn as its merged row, as the session picker does.
      account: picked ?? (fromProject !== undefined ? accountId(own, fromProject) : undefined),
      accounts: list ? {
        value: picked,
        automatic: options.find((choice) => choice.value === (inherited != null ? accountId(own, inherited) : undefined))?.label ?? "Account unavailable",
        onPick: (value) => {
          const picks = { ...draft.accounts };
          if (value === undefined) delete picks[each];
          else picks[each] = value;
          // Held as a pick, so the model shown stays while the new login's models load and the picker stays open.
          const hold = candidate || !model ? undefined : model;
          const was = draft.pickedModel ?? hold;
          if (was && !pickedOn.has(was)) pickedOn.set(was, groups?.find((group) => group.provider === was.provider)?.account);
          set({ accounts: picks, ...(hold ? { model, pickedModel: hold } : {}) });
        },
      } : undefined,
    };
  };
  const verify = showAccount || projectDefault != null;
  const badPick = Boolean(picked && freshOf(picked.provider) && (!agent || agent.unavailable || !listedModel));
  const accountBlocked = verify && !freshOf(provider) ? listError ?? "Checking the selected agent and account…"
    : (verify && (!agent || agent.unavailable || !listedModel)) || badPick
      ? agent?.error ?? "Choose an available agent and account to start this chat."
      : undefined;
  // What the agent or model says of Send, as it last stood while a pick's list is read again: Send never flashes grey as one settles.
  const lastSaid = useRef<string | undefined>(HOME_WORDS.pickModel);
  const checking = !listError && (verify ? !freshOf(provider) : !model && !fresh && offered?.length !== 0);
  if (!checking) lastSaid.current = accountBlocked ?? (model ? undefined : HOME_WORDS.pickModel);
  const levels = agent ? levelsOf(agent.levels, agent.provider, model?.model, groups) : [];
  const other = agent?.level && !levels.includes(agent.level) ? levels[0] : undefined;
  const pick = !agent || agent.held ? undefined : levels.includes(draft.level!) ? draft.level : other;
  const level = pick ?? agent?.level ?? undefined;
  const place = { workIn, base: base ?? repo.info?.current ?? null, worktree, review: draft.review, carry: carryShown && carry, scratch };
  // Home's Schedule saves what New schedule does, a branch: the one picked here or the picked worktree's, else the default.
  const onBranch = workIn === "existing" ? repo.info?.worktrees.find((each) => each.path === worktree)?.branch : workIn === "worktree" ? base : null;
  const from = onBranch ?? repo.info?.default ?? repo.info?.current ?? null;

  return (
    <>
      <HomeView
        // Drawn again on another draft's words: the composer reads `initial` as it mounts.
        key={key}
        review={draft.review && prName(draft.review)}
        // Its project is looked up first: until then it can't start.
        projects={draft.review && reviewIn === undefined ? undefined : projects}
        project={project}
        // What's in the other draft is Rust's to say.
        onProject={(id) => (mine ? set({ project: id }) : daemon ? void pickHomeProject(id) : void showToast("Reconnecting…"))}
        onNoProject={() => (mine ? set({ project: null }) : daemon ? void pickHomeProject(null) : void showToast("Reconnecting…"))}
        onAddProject={openAddProject}
        workIn={workIn}
        localHolder={workIn === "local" && id ? rows?.find((row) => row.project === id && row.local && !row.archived) : undefined}
        onWorkIn={(next) => saveWorkIn(next)}
        repo={repo}
        base={base}
        onBase={(branch) => id && set({ spot: { project: id, base: branch }, once: undefined, scratch: undefined })}
        scratch={scratch}
        onScratch={mine && (() => set({ scratch: id }))}
        carry={carry}
        onCarry={carryShown ? setCarry : undefined}
        worktree={worktree}
        worktreeName={once?.name}
        onWorktree={(path) => saveWorkIn("existing", path)}
        // Only a fresh list can say no model is available: a cached one before any check offers none, so it reads as loading.
        groups={fresh || model ? pickerGroups : null}
        model={model}
        onModel={(choice) => (mine || dropWarm(), pickedOn.set(choice, pickerGroups?.find((group) => group.provider === choice.provider)?.account), set({ pickedModel: choice, model: choice }))}
        usageFor={usageFor}
        pickerProvider={provider}
        accountBlocked={mine?.held ?? accountBlocked}
        sendHeld={mine?.held ?? lastSaid.current}
        accountWarning={freshOf(provider) ? accountBlocked : undefined}
        onSetUp={setSetUp}
        level={agent && (!mine || levels.length > 0) && <LevelPicker levels={levels} level={pick ?? agent.level} held={agent.held} onChange={(level) => set({ level })} select={mine && SCHEDULE_WORDS.permissions} />}
        asks={level === "ask"}
        overnight={draft.overnight === true}
        onOvernight={mine ? undefined : (overnight) => setHomeDraft({ overnight })}
        modelError={listError}
        offline={!daemon}
        leaving={project?.leaving}
        draft={key}
        initial={mine ? mine.words : draftOf(key)}
        onDraft={mine ? mine.onWords : (text) => {
          keepDraft(daemonRun, key, text);
          // Nothing is made in a project whose Remove is on its way: a warm chat there would hold it up.
          if (!project?.leaving) warmFor(id ?? null, workIn === "worktree" && !draft.review && project?.kind !== "folder", model ?? undefined, pick ?? agent?.level ?? undefined, chosen);
        }}
        loadDraft={mine ? undefined : () => loadDraft(daemonRun, key)}
        focus={draft.focus}
        onSend={(text, parts) => model && !accountBlocked && (mine ? mine.onStart(startArgs(id ?? null, place, model, text, pick ?? agent?.level ?? undefined, parts, draft.overnight, chosen)) : start(id ?? null, place, model, text, pick ?? agent?.level ?? undefined, parts, draft.overnight, chosen))}
        // Home's own draft as a schedule: it empties as a send does, and nothing starts now.
        onSchedule={mine || draft.review || inBar ? undefined : (text, parts, { when, limit, decide, scratch }, done) => model && !accountBlocked && scheduleDraft({ name: "", when, limit, decide, start: startArgs(id ?? null, { workIn: "worktree", base: from, worktree: null, scratch }, model, text, pick ?? agent?.level ?? undefined, parts, draft.overnight, chosen) }, () => {
          keepDraft(daemonRun, key, EMPTY_DRAFT);
          setHomeDraft({ overnight: undefined });
          done();
        })}
        scheduleFrom={project ? from : null}
        submit={mine?.submit}
        below={mine?.below}
      />
      <SetUpAgentDialog
        name={setUp}
        onClose={() => {
          setSetUp(null);
          load();
        }}
      />
    </>
  );
}

/**
 * A session started from Home: its first message under the thread until Rust says how it went [D30, D54]. Sent:
 * shown sent at once (unconfirmed while the link is down). Refused: the kit's failed bubble, with Try again and Discard.
 * Logged but not delivered: the thread already shows the message, so only the line saying so, with the same two.
 */
export function StartingBubble({ id }: { id: string }) {
  const entry = useStarting().get(id);
  const session = useSyncExternalStore(threadSource.subscribe, threadSource.get);
  const inThread = Boolean(entry && session?.items.length && session.turns.some((turn) => turn.id === entry.cid));
  // In the thread, Rust's row is the message: only a logged-but-not-delivered start says more.
  if (!entry || (inThread && entry.outcome !== "logged")) return null;
  // One that may have reached its agent, or is in its log, is only tried again [C75]; one whose session stays after a refusal can go.
  const droppable = entry.left || (!entry.maybe && entry.outcome !== "logged");
  const again = !entry.asking && (
    <>
      <Button variant="link-blue" size={null} onClick={() => retry(id)}>
        Try again
      </Button>
      <Button variant="link-blue" size={null} onClick={() => discard(id)}>
        Discard
      </Button>
    </>
  );
  // A fork has no message: wave 1's setup line until its thread opens with the inherited rows [D30, D160].
  if (entry.fork) {
    if (entry.error) return <ErrorLine size="sm" error={`Couldn't fork · ${entry.error}`} actions={again} />;
    if (entry.fork.where !== "worktree") return <WorkingLine state="live">{STARTING_CONVERSATION}</WorkingLine>;
    return <SetupRow keep={id} setup={{ state: "running", after: null, steps: [] }} />;
  }
  if (inThread) {
    return (
      <ErrorLine
        size="sm"
        error={entry.error ? `Couldn't send your message · ${entry.error}` : null}
        actions={
          !entry.asking && (
            <>
              {!entry.left && (
                <Button variant="link-blue" size={null} onClick={() => retry(id)}>
                  Try again
                </Button>
              )}
              {droppable && (
                <Button variant="link-blue" size={null} onClick={() => discard(id)}>
                  Discard
                </Button>
              )}
            </>
          )
        }
      />
    );
  }
  // The footer's gap is the first row's (thread.tsx), so Rust's row takes its place without a shift.
  return (
    <UserBubble
      keep={entry.cid}
      text={entry.text}
      time={entry.sent}
      // Its time and actions in view while only the starting line is under it, as over Thinking (thread.tsx).
      older={Boolean(entry.worktree || (session?.id === id && session.setup))}
      // Rust moves its files into the session as the start begins, before the worktree is made.
      // shortcut: a start held back by a tab move, or refused before the move, shows broken thumbnails until Rust's row; upgrade when the start reply says the files moved.
      owner={id}
      parts={entry.parts ? (JSON.parse(entry.parts) as Draft).parts : undefined}
      unconfirmed={entry.unknown}
      failed={entry.error}
      signIn={entry.signIn}
      maybe={entry.maybe}
      onRetry={entry.asking || entry.left ? undefined : () => retry(id)}
      onDiscard={entry.asking || !droppable ? undefined : () => discard(id)}
    />
  );
}

/** A worktree being made, under the pending message until its row is in the thread, which then draws it [D77]. */
export function StartingSetup({ id }: { id: string }) {
  const entry = useStarting().get(id);
  const session = useSyncExternalStore(threadSource.subscribe, threadSource.get);
  const backend = entry?.args[entry.args.indexOf("--backend") + 1];
  const cli = useAgents().list?.find((each) => each.name === backend)?.label ?? null;
  if (!entry || entry.fork) return null;
  // Rust sends the setup's place with the message's row, so the thread takes it over in the same frame.
  const mine = session?.id === id;
  if (mine && session.turns.some((turn) => turn.id === entry.cid)) return null;
  // Until Rust's first word on it, the worktree being made is the one asked for, as the card shows with the message.
  // Its agent's step under the worktree's while the start is out, as the thread draws it once it has the turn.
  const going = !entry.error && !entry.unknown && entry.outcome !== "logged";
  const setup = (mine && session.setup && (going ? launching(session.setup, cli) : session.setup)) || (entry.worktree && !entry.error && !entry.outcome ? pendingSetup(entry.worktree.base) : null);
  if (!setup) return null;
  // Its turn's header is there from the start, as the thread draws it, so nothing moves when the turn comes [D85]; its clock starts with Rust's turn.
  // A start that failed or can't be confirmed has no turn coming: no "Working" over it.
  return (
    <>
      {/* The thread's gaps (rows.tsx): its turn's header 12 under the message, the setup 12 under that. */}
      {!entry.error && !entry.unknown && (
        <div className="pt-3">
          <WorkHeader turn={{ id: entry.cid, status: "running", startedAt: Infinity, endedAt: null }} work={undefined} open={null} onToggle={() => {}} />
        </div>
      )}
      <div className="pt-3">
        <SetupRow keep={`${id}:setup`} setup={setup} whole />
      </div>
    </>
  );
}

/** While its start is out and nothing's gone wrong, a shimmering line under the message (D487); one with a worktree has its agent's step in its setup row instead [D77]. */
export function StartingLine({ id }: { id: string }) {
  const entry = useStarting().get(id);
  const session = useSyncExternalStore(threadSource.subscribe, threadSource.get);
  // Kept until the thread has its turn, which draws Thinking in the same frame, so nothing blank comes between.
  if (!entry || entry.fork || entry.error || entry.unknown || entry.outcome === "logged") return null;
  if (session?.id === id && session.turns.some((turn) => turn.id === entry.cid)) return null;
  if (entry.worktree || (session?.id === id && session.setup)) return null;
  // Straight under the message, where Thinking takes its place: 12 under its actions, as in the thread.
  return (
    <div className="pt-3">
      <WorkingLine state="live">{STARTING_CONVERSATION}</WorkingLine>
    </div>
  );
}
