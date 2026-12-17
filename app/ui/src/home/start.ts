import { useEffect, useSyncExternalStore } from "react";

import { daemonRun, failure } from "../session/composer";
import { type Draft, EMPTY_DRAFT, isEmpty, plainText } from "../components/composer/draft";
import { draftOf, flushDraft, HOME_DRAFT, keepDraft, loadDraft, moveDraft, oldProject, resyncDraft, revOf, takeBack } from "../session/draft";
import { adopt, draftArgs, keep } from "../session/sent";
import { flagOf, forget, goingOf, type Going, keptOf, loggedWhy, owned, startOutcome, UNCONFIRMED } from "../session/uncertain";
import { dropTiles, flushFiles } from "../session/files";
import type { ModelChoice } from "../components/composer/model-picker";
import type { PermissionLevel } from "../components/composer/pickers";
import { allowDraftRuns, ask, holding, holdRuns, openThread, releaseRuns, type Row, threadSource, useDaemonProjects, useOnline, useRows, useThread, view } from "../daemon";
import { ALL, spaceHere } from "../sidebar/here";
import { keepDraft as keepSpace } from "../sidebar/spaces";
import { store } from "../onboarding/api";
import { type Shown, useAllProjects } from "../projects/projects";
import { newId } from "../session/store";
import { begun } from "../../../shared/rows";
import { latestOf } from "../../../shared/session/model";
import { sessionId } from "../../../shared/session/side";
import { flushChips } from "../panel/chips";
import { carryHome, CHAT, dropTabs, HOME, isRef, openTab, rereadTabs, selectTab, setHomeTabs, type Tab, tabsSettled, takeTabs } from "../shell/tab-store";
import { prName, reviewChats, showPr } from "../pull-requests/route";
import type { WorkIn } from "./pills";
import { sendFailed } from "../thread/follow";
import { placeOnOpen } from "../thread/place";
import { carryViews } from "../device/views";
import { carryPanel, dropPanel } from "../panel/memory";
import { takeWarm } from "./warm";

/*
 * Home's draft and the sessions it starts [D30, D161]. Its project and model live in memory; its words are kept by
 * Rust, like a session's draft. A send makes the session's id and its message's command id here, opens the session at once and
 * runs `start` behind it. Until Rust's row exists the row shows from here, under the short title Rust gives the
 * message [D186]; the message shows until Rust says how it went, by its command id [D54]:
 * - delivered: done, once the open thread has its turn;
 * - logged (in the log, delivery not proven): the session is "undelivered", and Try again is Rust's recover;
 * - refused or not logged: Try again runs the same start again, which finishes a setup cut short;
 * - the link lost: asked again under the same ids on reconnect, where a logged id is never sent twice.
 * Kept first in the app's own store (uncertain.ts), then in Rust's book of the Home draft it came from (`--home`), so a
 * reload shows it again; Try again is Rust's `retry` of it, Discard Rust's `drop` [C65]. Refused, Rust takes back what
 * the session took and deletes it, then gives its words back to that draft; one whose worktree was made stays, with the
 * reason, until Discard. A made session that can't be deleted stays with the reason too [D35].
 */

export type HomeDraft = {
  /** The project this is the draft of; null: Chats', a chat in no project [D388]. */
  project: string | null;
  /** The base branch picked here, for that project only; where it works is the project's own (`work_in`). */
  spot?: { project: string; base?: string };
  /** The resolved model shown here (for Note chat); never read back as an explicit pick. */
  model: ModelChoice | null;
  /** An explicit model pick in this draft, kept until started or changed. */
  pickedModel?: ModelChoice;
  /** Account overrides by provider, kept until this draft starts its chat. */
  accounts?: Record<string, string>;
  /** The permission level picked here (1t's LevelPicker); unset: Rust's default for the project. */
  level?: PermissionLevel;
  /** Overnight picked here, for the next session only. */
  overnight?: boolean;
  /** Bumped to put the cursor in the field. */
  focus: number;
  /** A chat's "New chat in this worktree": this draft only works in that worktree, the project's saved place untouched [D152]. */
  once?: { project: string; worktree: string; name: string };
  /** Existing worktree picked here with none to work in yet, for that project: shown till one is, never saved without one. */
  existing?: string;
  /** A PR's review chat not started yet, on the Pull Requests page: its ref [D162]. */
  review?: string;
  /** No checkout picked here, for that project: a draft of its own's (a schedule's) only. */
  scratch?: string;
};
// The project of the draft last open, "" for Chats', so a relaunch opens it again; never set: nothing yet, or an older build's.
const LAST = "home.project";
const FRESH: HomeDraft = { project: null, model: null, focus: 0 };
/** Review chats' draft and tabs, one for every PR not yet asked about; in no project [D162]. */
const REVIEW_DRAFT = `${HOME_DRAFT}:review`;
/** Where a draft's words and tabs are kept: each project has one, and Chats one. */
export const draftKey = (d: Pick<HomeDraft, "project" | "review"> = draft.get()) => (d.review ? REVIEW_DRAFT : d.project ? `${HOME_DRAFT}:${d.project}` : HOME_DRAFT);
const draft = store<HomeDraft>({ ...FRESH, project: localStorage.getItem(LAST) || null });
queueMicrotask(() => setHomeTabs(draft.get().project));
export const useHomeDraft = draft.use;
// Each draft as it was left, by its key.
const kept = new Map<string, HomeDraft>();
/** A change that moves to another draft keeps this one, its tabs with it, and takes that one back as it was left. */
export function setHomeDraft(change: Partial<HomeDraft>): void {
  const now = draft.get();
  const next = { ...now, ...change };
  if (next.project !== now.project) localStorage.setItem(LAST, next.project ?? "");
  const [from, to] = [draftKey(now), draftKey(next)];
  if (from === to) return draft.set(next);
  kept.set(from, now);
  // The review chat's draft holds the project of the one it was opened over, which comes back after it.
  draft.set({ ...(kept.get(to) ?? FRESH), ...change, project: next.project, focus: next.focus });
  setHomeTabs(next.review ? null : next.project, next.review && REVIEW_DRAFT);
}

/** `project`'s draft, or Chats', as it was left, with the cursor in the field [D184]. */
export function newSession(project: string | null): void {
  setHomeDraft({ project, review: undefined, focus: draft.get().focus + 1 });
  window.location.hash = "";
}

/** Home in `project`, its next session working in `worktree` (`name`: its chat's) once: a chat's "New chat in this worktree" [D152]. */
export function newChatIn(project: string, worktree: string, name: string): void {
  newSession(project);
  setHomeDraft({ once: { project, worktree, name } });
  selectTab(HOME, CHAT);
}

/** New chat's project: the draft last open's, in the Inbox or when that project is in the space showing; else none. */
export function spaceProject(): string | null {
  const [space, last] = [spaceHere(), draft.get().project];
  const project = last ? view.projects?.find((each) => each.id === last) : undefined;
  return space === null || space === ALL || (project && (project.space ?? view.spaces?.[0]?.id ?? space) === space) ? last : null;
}
export const newChat = () => newSession(spaceProject());

const keyOf = (project: string | null) => draftKey({ project });
/** Words, chips and files go from one draft to another, which has none. */
function moveWords(from: string, to: string): void {
  moveDraft(daemonRun, from, to);
  dropTiles(from);
}

/** A tab that shows the same in any project, or none: files, terminals and the like read their draft's. */
const anywhere = (tab: Tab, project: string | null) => tab.kind === "new" || tab.kind === "browser" || tab.kind === "attachment" || (tab.kind === "note" && project === null) || (tab.kind === "pr" && isRef(tab.target));

/**
 * A draft's own project picker: another project's draft, or Chats'. What's typed here goes along when that one is
 * empty, with the tabs that show the same there; the rest stay. One with words or tabs of its own opens as it was left,
 * but for the model picked here, which always goes along.
 */
export async function pickHomeProject(project: string | null): Promise<void> {
  const [from, to] = [draftKey(), keyOf(project)];
  if (from === to) return;
  const [here, there] = await Promise.all([tabsSettled(from), tabsSettled(to), loadDraft(daemonRun, to)]);
  const theirs = draftOf(to);
  // Moved on meanwhile, or Rust hasn't said what's in that one.
  if (draftKey() !== from || !theirs) return;
  const now = draft.get();
  if (isEmpty(theirs) && there.tabs.length === 0) {
    // Its model and the like go along; a chat's worktree is this project's only.
    kept.set(to, { ...now, once: undefined });
    moveWords(from, to);
    takeTabs(from, to, here.tabs.filter((tab) => anywhere(tab, now.project)).map((tab) => tab.id));
    draft.set({ ...now, pickedModel: undefined, accounts: undefined, once: undefined });
  }
  setHomeDraft({ project, ...(now.pickedModel && { pickedModel: now.pickedModel, model: now.pickedModel }) });
}

/**
 * Once, on the first launch with a draft for each project: the one New chat draft of before goes to the project it
 * showed, words and tabs: the one picked in it, else the one last sent to, else the first added. That project's own
 * words stay, and New chat's are then Chats', with the tabs that show the same there.
 */
export async function splitNewChat(projects: Shown[], rows: Row[]): Promise<void> {
  if (localStorage.getItem(LAST) !== null) return;
  const [old] = await Promise.all([tabsSettled(HOME_DRAFT), loadDraft(daemonRun, HOME_DRAFT)]);
  const words = draftOf(HOME_DRAFT);
  if (!words) return;
  const picked = oldProject(HOME_DRAFT);
  const latest = latestOf(rows)?.project;
  const none = picked === null || (picked === undefined && isEmpty(words) && old.tabs.length === 0);
  const project = none ? undefined : (projects.find((each) => each.id === picked) ?? projects.find((each) => each.id === latest) ?? projects[0])?.id;
  if (project) {
    const to = keyOf(project);
    await Promise.all([tabsSettled(to), loadDraft(daemonRun, to)]);
    const theirs = draftOf(to);
    if (!theirs) return;
    const goes = isEmpty(theirs) || isEmpty(words);
    if (goes) moveWords(HOME_DRAFT, to);
    takeTabs(HOME_DRAFT, to, old.tabs.filter((tab) => goes || !anywhere(tab, project)).map((tab) => tab.id));
    if (draft.get().project === null && isEmpty(draftOf(HOME_DRAFT)!)) setHomeDraft({ project });
  }
  if (localStorage.getItem(LAST) === null) localStorage.setItem(LAST, "");
}

/** `outcome` is Rust's for the message; `asking` while a command is out; `error` why it didn't go. */
type Starting = {
  id: string;
  cid: string;
  project: string | null;
  model?: ModelChoice;
  text: string;
  /** The draft as Rust takes it, when it holds more than words. */
  parts?: string;
  title: string;
  args: string[];
  /** When it was sent; none for one Rust's book brought back after a reload, as the book keeps no time. */
  sent?: number;
  outcome?: "delivered" | "logged";
  /** Refused because no account it could start on is signed in: its line offers Sign in [C36]. */
  signIn?: boolean;
  asking: boolean;
  /** The link dropped before an answer: asked again on reconnect. */
  unknown?: boolean;
  error?: string;
  /** It may have reached its agent: Rust couldn't say. */
  maybe?: boolean;
  /** Its session couldn't be deleted: only Discard goes on with it. */
  left?: boolean;
  /** The Home draft it was sent from, which Discard puts the words back in. */
  draft?: string;
  /** A fork of session `source` [D1063]: no message; `cid` is the answer's, whose turn its thread starts with. */
  fork?: { source: string; where: string };
  /** Starting in a new worktree from `base`, so its setup shows before Rust's first word on it [D77]. */
  worktree?: { base: string };
  /** Run once Rust delivered it. */
  then?: () => void;
};
const starting = store<ReadonlyMap<string, Starting>>(new Map());
// Each start's title, kept past the start: Rust's row is untitled until its index reads the first message, after the thread has it.
const titles = new Map<string, string>();
// A row whose time is unknown sorts as of this page's load, where a reload put it before.
const loaded = Date.now();
export const useStarting = starting.use;

const get = (id: string) => starting.get().get(id);
const add = (entry: Starting) => starting.set(new Map(starting.get()).set(entry.id, entry));
function put(id: string, change: Partial<Starting> | null): void {
  const next = new Map(starting.get());
  const now = next.get(id);
  if (change === null) next.delete(id);
  else if (now) next.set(id, { ...now, ...change });
  starting.set(next);
}

const reason = (reply: Record<string, any>) => String(reply.message ?? reply.error ?? "Refused");
const isOpen = (id: string) => window.location.hash === `#thread/${encodeURIComponent(id)}`;
/** A start that made no session: what waited for it is dropped, never sent, its tabs Home's again. */
function gone(id: string): void {
  releaseRuns(id, true);
  dropTabs(id);
  dropPanel(id);
}

/** A start's or recover's reply, read by its outcome (app/shared/session/uncertain.ts), never by the session merely existing. */
function land(id: string, reply: Record<string, any>): void {
  const outcome = startOutcome(reply);
  const entry = get(id);
  // A chat Rust has made can save edits even before the book has its first message.
  // With no session or verdict, Try again can release the writes and Discard drops them.
  if (outcome === "back") gone(id);
  else if (outcome !== "unknown" && (owned(reply) || entry?.fork)) releaseRuns(id);
  else if (outcome === "refused" && reply.session === id) allowDraftRuns(id);
  if (!entry) return;
  if (outcome === "unknown") return put(id, { asking: false, unknown: true });
  const key = entry.draft ?? HOME_DRAFT;
  if (!entry.fork && owned(reply)) forget(key, entry.cid);
  switch (outcome) {
    case "back":
      // Its session is gone, Rust says: its words and files are the draft's again, over what's typed there since.
      if (Array.isArray(reply.parts)) takeBack(daemonRun, key, { cid: entry.cid, parts: reply.parts, attachmentIds: reply.attachmentIds ?? [], error: reply.ok ? undefined : failure(reply), signIn: reply.error === "sign_in", typed: reply.typed });
      else resyncDraft(daemonRun, key);
      put(id, null);
      rereadTabs(key);
      if (entry.model) {
        if (draftKey() === key && !draft.get().pickedModel) draft.set({ ...draft.get(), pickedModel: entry.model, model: entry.model });
        else if (kept.has(key) && !kept.get(key)!.pickedModel) kept.set(key, { ...kept.get(key)!, pickedModel: entry.model, model: entry.model });
      }
      if (isOpen(id)) newSession(entry.project);
      return;
    // In its session's log already, or settled: the session's own row and recover take over [D54].
    case "went":
      return put(id, null);
    case "delivered":
      // Kept until Rust's row has it and, when open, its thread has the turn (useStartingRows).
      put(id, { asking: false, unknown: false, outcome: "delivered", error: undefined });
      get(id)!.then?.();
      // It read "not found" before Rust had it: only the open thread is asked again [D40].
      if (isOpen(id)) openThread(id);
      return;
    case "logged":
      return put(id, { asking: false, unknown: false, outcome: "logged", error: loggedWhy(reply) });
  }
  put(id, { asking: false, unknown: false, error: failure(reply), maybe: reply.unsettled === true, left: reply.left === true, signIn: reply.error === "sign_in" });
  if (!entry.fork) sendFailed(entry.cid);
  rereadTabs(key);
}

/** Rust's short title for `entry`'s row; with no words typed, from its paste, files or images. */
function askTitle(entry: Starting): void {
  const parts = entry.parts ? ["--parts", entry.parts, "--session", entry.id] : [];
  ask({ op: "run", args: ["title", entry.text, ...parts] }, (reply) => reply.ok && put(entry.id, { title: reply.title }));
}

function runStart(entry: Starting): void {
  put(entry.id, { asking: true, unknown: false, error: undefined });
  // Rust's short title, back long before the worktree is made [D186]; asked again if the link took it.
  if (!entry.title) askTitle(entry);
  const kept = entry.draft === undefined ? undefined : keptOf(entry.draft, entry.cid);
  ask({ op: "run", args: [...entry.args, ...(kept ? draftArgs(kept.draft, kept.rev ?? null) : [])] }, (reply) => land(entry.id, reply));
}

/** The app's copy of `entry` to Rust first, if Rust may not have it: null once Rust's book has it, else Rust's answer. */
async function booked(entry: Starting): Promise<Record<string, any> | null> {
  const kept = keptOf(entry.draft ?? HOME_DRAFT, entry.cid);
  const adopted = kept && !kept.booked ? await adopt(daemonRun, entry.draft ?? HOME_DRAFT, kept) : { kept: true };
  return adopted.kept ? null : adopted;
}

/**
 * Each start Home's draft `key` holds, in Rust's book or as the app's own copy whose reply never came, shown again
 * after a reload; a copy Rust may not have is handed to it [C65]. PROPOSED: "it couldn't be confirmed" for one Rust
 * holds but can't say of.
 */
async function restore(key: string): Promise<void> {
  await loadDraft(daemonRun, key);
  for (const each of goingOf(key).filter((one) => one.kind === "start" && one.op[1] && !get(one.op[1]))) {
    // One whose session couldn't go is named by its session alone: its words are its draft's, its project its key's.
    const project = flagOf(each.op, "--project") ?? (key === REVIEW_DRAFT || key === HOME_DRAFT ? null : key.slice(HOME_DRAFT.length + 1));
    const entry: Starting = { id: each.op[1], cid: each.cid, project, text: flagOf(each.op, "--text") ?? plainText(each.draft.parts), parts: flagOf(each.op, "--parts") ?? JSON.stringify(each.draft), title: "", args: each.op, sent: each.at, asking: false, draft: key, error: each.stuck ?? UNCONFIRMED, maybe: each.reached !== false, left: each.left };
    add(entry);
    // Rust's short title is the app's alone, gone with a reload: asked again [D186].
    askTitle(entry);
    if (!each.booked) void booked(entry).then((reply) => reply && reply.error !== "disconnected" && land(entry.id, reply));
  }
}

export { sessionId };
/** Where a project's session works: `base` for a new worktree, `worktree` for an existing one; `scratch`, in no checkout. */
export type Place = { workIn: WorkIn; base: string | null; worktree: string | null; review?: string; carry?: boolean; scratch?: boolean };

const placeArgs = ({ workIn, base, worktree, carry, scratch }: Place): string[] =>
  scratch ? ["--scratch"] : workIn === "local" ? ["--local"] : workIn === "existing" ? ["--local", "--cwd", worktree!] : [...(base ? ["--base", base] : []), ...(carry ? ["--carry-changes"] : [])];

/** What a start from the draft says of its chat, without its session id, `--cid`, `--home` and `--carry-tabs`: a schedule's `start`. */
export function startArgs(project: string | null, place: Place, model: ModelChoice, text: string, level?: string, parts?: string, overnight?: boolean, account?: string): string[] {
  const args = ["--backend", model.provider, ...(project ? ["--project", project, ...placeArgs(place)] : ["--scratch", ...(spaceHere() && spaceHere() !== ALL ? ["--space", spaceHere()!] : [])]), "--model", model.model, "--text", text];
  if (model.effort) args.push("--effort", model.effort);
  if (account !== undefined) args.push("--account", account);
  if (model.fast) args.push("--fast");
  if (level) args.push("--level", level);
  if (overnight) args.push("--overnight");
  // Its files move from Home's draft folder into the session [D2022 #18].
  if (parts) args.push("--parts", parts);
  return args;
}

/** Starts a session from the draft and opens it at once; the draft's text goes. With no project it's a chat in a folder of its own [D388]. */
export function start(project: string | null, place: Place, model: ModelChoice, text: string, level?: string, parts?: string, overnight?: boolean, account?: string): void {
  // The chat opened while its words were typed, where it's this one's [D202].
  const id = takeWarm(place.workIn === "worktree" && !place.review ? project : null, model, level, account) ?? sessionId();
  const cid = newId();
  const key = draftKey();
  const link = place.review && `\n\n${prUrl(place.review)}`;
  const args = ["start", id, ...startArgs(project, place, model, text + (link || ""), level, link && parts ? withLink(parts, link) : parts, overnight, account), "--cid", cid, "--home", key, ...(place.review ? [] : ["--carry-tabs"])];
  const entry: Starting = { id, cid, project, model, text, parts, title: place.review ? reviewTitle(place.review) : "", args, sent: Date.now(), asking: true, draft: key, ...(project && place.workIn === "worktree" && place.base && { worktree: { base: place.base } }), ...(place.review && { then: reviewStarted(id, place.review) }) };
  add(entry);
  // Kept before the field empties, with the draft it came from and the revision then, so a reload loses nothing.
  const words: Draft = parts ? JSON.parse(parts) : { parts: [text], attachmentIds: [] };
  keep(key, { cid, kind: "start", op: args, draft: words, rev: revOf(key), at: entry.sent } satisfies Going);
  placeOnOpen(id, cid);
  // The next new session starts on the project's default level again, as the old app's did.
  setHomeDraft({ level: undefined, overnight: undefined, once: undefined, accounts: undefined, pickedModel: undefined, model });
  // Emptied, Rust drops the saved draft only; its files wait for the start to take them.
  keepDraft(daemonRun, key, EMPTY_DRAFT);
  holdRuns(id);
  const kept = keepSpace(); // A new space is kept by its first chat, before the chat opens and starts in it.
  if (place.review) showPr(place.review); else window.location.hash = `#thread/${encodeURIComponent(id)}`;
  carryHome(id, () => void kept.then(() => runStart(entry)));
  if (!place.review) {
    carryViews(key, id);
    carryPanel(key, id);
  }
}

export const reviewTitle = (ref: string) => `Reviewing ${prName(ref)}`;
// shortcut: the PR rides in the first message as its link, not a PR chip; a chip once the composer's PR chips exist [D171].
const prUrl = (ref: string) => ref.replace(/^([^#]+)#(\d+)$/, "https://$1/pull/$2");
// Rust builds the prompt from the parts when there are any, so the link goes in them too.
function withLink(parts: string, link: string): string {
  const draft = JSON.parse(parts) as Draft;
  return JSON.stringify({ ...draft, parts: [...draft.parts, link] });
}

/** A review chat stays on the Pull Requests page as the PR's, its PR tab carried from the draft's, then kept by Rust [D162]. */
function reviewStarted(id: string, ref: string): () => void {
  reviewChats.set({ ...reviewChats.get(), [ref]: id });
  return () => {
    // Named as a review chat, not after its first message.
    ask({ op: "run", args: ["rename", id, reviewTitle(ref)] }, () => {});
    openTab(id, "pr", ref);
    openThread(id);
  };
}

/** Forks session `source` at answer `at` and opens the fork at once, pending, under the title Rust gives it [D30, D1063]. */
export function startFork(source: string, project: string | null, at: string, where: string, fingerprint: string, title: string, to?: ModelChoice): void {
  const id = sessionId();
  const args = ["fork", source, id, "--at", at, "--where", where, "--fingerprint", fingerprint];
  // Another agent or model goes on from there [D1081].
  if (to) args.push("--to", to.provider, "--model", to.model, ...(to.effort ? ["--effort", to.effort] : []), ...(to.fast ? ["--fast"] : []));
  const entry: Starting = { id, cid: at, project, text: "", title, args, sent: Date.now(), asking: true, fork: { source, where } };
  add(entry);
  holdRuns(id);
  window.location.hash = `#thread/${encodeURIComponent(id)}`;
  runStart(entry);
}

/** Again: Rust's recover for a message logged but not delivered; otherwise Rust's `retry` of the same start under the same ids. */
export function retry(id: string): void {
  const entry = get(id);
  if (!entry || entry.asking || entry.left) return;
  if (entry.fork) return runStart(entry);
  put(id, { asking: true, unknown: false, error: undefined });
  if (entry.outcome === "logged") return void ask({ op: "run", args: ["recover", id] }, (reply) => land(id, reply));
  void booked(entry).then((reply) => (reply ? land(id, reply) : void ask({ op: "run", args: ["draft", entry.draft ?? HOME_DRAFT, "retry", entry.cid] }, (again) => land(id, again))));
}

/** The start goes: Rust deletes what's left of its session and gives its words and files back to its draft (`drop`) [D35]; a fork's session is deleted. */
export function discard(id: string): void {
  const entry = get(id);
  if (!entry || entry.asking) return;
  put(id, { asking: true });
  if (entry.fork) {
    const fork = entry.fork;
    return void ask({ op: "run", args: ["delete", id] }, (reply) => {
      // Never made (no session.json): nothing of it is anywhere but here.
      const gone = reply.ok || /os error 2\b|no session "/.test(String(reply.error));
      if (!gone) return put(id, { asking: false, error: `Couldn't discard it: ${reason(reply)}` });
      put(id, null);
      if (isOpen(id)) window.location.hash = `#thread/${encodeURIComponent(fork.source)}`;
    });
  }
  const dropped = (reply: Record<string, any>) => {
    if (reply.given_back || reply.went) return land(id, reply);
    // Back already, or never in Rust's book.
    if (reply.ok) return (gone(id), put(id, null));
    put(id, { asking: false, error: reply.left ? reason(reply) : `Couldn't discard it: ${failure(reply)}`, left: reply.left === true });
  };
  // Save what Rust copies back before it deletes the session [C80].
  void (async () => {
    if (!holding(id)) {
      const saved = await flushChips(id);
      if (saved.ok === false) return put(id, { asking: false, error: `Couldn't discard it: ${failure(saved)}` });
      if (!(await flushFiles(id)) || !(await flushDraft(daemonRun, id))) {
        return put(id, { asking: false, error: "Couldn't discard it: the draft or its files couldn't be saved." });
      }
    }
    return booked(entry).then((reply) => (reply ? dropped(reply) : void ask({ op: "run", args: ["draft", entry.draft ?? HOME_DRAFT, "drop", entry.cid] }, dropped)));
  })();
}

const NOOP = () => () => {}, NO_TURN = () => false;
/** Rust's rows with each start Rust has no row for yet [D30]; reopens the open thread when Rust's row arrives. */
export function useStartingRows(open: string | null): Row[] | undefined {
  const [daemon, rows, projects] = [useOnline(), useRows(), useDaemonProjects()];
  const pending = starting.use();
  const thread = useThread();
  const openPending = open ? pending.get(open) : undefined;
  const watchOpen = openPending?.outcome === "delivered";
  // Subscribe to the live thread only while the open session is still starting, returning a boolean so streaming never re-renders App.
  const openHasTurn = useSyncExternalStore(watchOpen ? threadSource.subscribe : NOOP, watchOpen ? () => { const s = threadSource.get(); return Boolean(s?.items.length && s.turns.some((turn) => turn.id === openPending.cid)); } : NO_TURN);
  useEffect(() => { if (daemon) for (const entry of pending.values()) if (entry.unknown && !entry.asking) retry(entry.id); }, [daemon]);
  // Every Home draft's starts, once read: after a reload, its rows come from Rust's book and the app's copies [C65].
  const keys = [HOME_DRAFT, REVIEW_DRAFT, ...(projects ?? []).map((each) => keyOf(each.id))].join("\n");
  useEffect(() => { if (daemon) for (const key of keys.split("\n")) void restore(key); }, [daemon, keys]);
  // Delivered, taken in by Rust's row and, when open, in its thread: nothing left to show from here.
  useEffect(() => {
    for (const entry of pending.values()) {
      if (entry.outcome === "delivered" && rows?.some((row) => row.id === entry.id && begun(row, Boolean(entry.fork))) && (entry.id !== open || openHasTurn)) put(entry.id, null);
    }
  }, [pending, rows, open, openHasTurn]);
  const known = Boolean(open && rows?.some((row) => row.id === open));
  useEffect(() => { if (known && open && thread?.id === open && thread.status === "missing") openThread(open); }, [known, open, thread?.status]);
  if (!rows) return rows;
  for (const entry of pending.values()) if (entry.title) titles.set(entry.id, entry.title);
  // While Rust finishes creating a new session (before its first message is logged), keep its optimistic title, timestamp and mark.
  const named = rows.some((row) => (!row.title && titles.has(row.id)) || pending.has(row.id))
    ? rows.map((row) => {
        const entry = pending.get(row.id);
        const title = row.title || entry?.title || titles.get(row.id) || row.title;
        if (!entry || begun(row, Boolean(entry.fork))) return title === row.title ? row : { ...row, title };
        const at = Math.max(row.sent, entry.sent ?? 0) || loaded;
        return { ...row, title, sent: at, updated: Math.max(row.updated, at), mark: entry.error ? ("amber" as const) : (row.mark ?? ("working" as const)) };
      })
    : rows;
  const mine = [...pending.values()].filter((entry) => !rows.some((row) => row.id === entry.id));
  if (mine.length === 0) return named;
  return [
    ...named,
    ...mine.map(({ id, project, model, title, sent, error, outcome, fork, args }) => ({
      id, title, space: flagOf(args, "--space") ?? undefined, state: error || outcome === "logged" ? "undelivered" : "starting", reason: null,
      mark: error ? ("amber" as const) : ("working" as const), resets: null, sent: sent ?? loaded, finished: 0,
      project, backend: model?.provider ?? "", updated: sent ?? loaded, items: 0, error: error ?? null, forkOf: fork?.source ?? null,
    })),
  ];
}

/** Whether session `id` was just started from Home and Rust's row hasn't taken over yet. */
export const justStarted = (id: string): boolean => Boolean(get(id));

/** The start of session `id` from Home, while it has anything to show. */
export const useStart = (id: string): Starting | undefined => starting.use().get(id);

/** The open draft's project, kept while a Remove of it settles; null for Chats' [D1039]. */
export function useHomeProject(): Shown | null {
  const { project } = useHomeDraft();
  return useAllProjects()?.find((each) => !each.pending && each.id === project) ?? null;
}
