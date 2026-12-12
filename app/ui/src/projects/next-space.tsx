import { useEffect, useEffectEvent, useRef, useState } from "react";

import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { Kbd } from "../components/kbd";
import { NavRow } from "../components/nav";
import { Skeleton } from "../components/skeleton";
import { useSidebar } from "../components/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { Folder, FolderPlus, Plus } from "../icons";
import { Avatar } from "../landing/pr-parts";
import { AskIdentity } from "../onboarding/sources";
import { BrandMark } from "../settings/plugins-marks";
import { askProjectRename } from "../sidebar/project-row";
import { ProjectBadge, TAGS, tintOf } from "../sidebar/row";
import { ADD_WORDS, PROJECT_ICONS, PROJECT_SPECTRUM } from "../../../shared/projects";
import { addAndLand, type Candidate, dropAdd, labelOf, openFolders, previewing, retryAdd, startEmpty, tintFor, useCandidates, useTask } from "./adding";
import { type Project, setProject, type Shown } from "./projects";
import { daemonSource, type GitIdentity } from "./store";

/*
 * The page after the last space (aE7YA): no form, a list. Its header field filters what isn't added yet and takes a
 * pasted path or Git URL; the first row is chosen, ↑↓ move, ↵ adds and lands, Esc goes back. The chosen row tints the
 * window and the header badge with the colour it would take, and Home's composer shows its name.
 */

const SPECTRUM = PROJECT_SPECTRUM.map((name) => PROJECT_ICONS.colours.indexOf(name));

/** The ten colour dots; hovered, `onHover` previews one. */
export function ColourDots({ value, onHover, onPick }: { value: number; onHover?: (tint: number | null) => void; onPick: (tint: number) => void }) {
  return (
    <div role="radiogroup" aria-label={ADD_WORDS.colour} className="flex items-center gap-1.5" onPointerLeave={() => onHover?.(null)}>
      {SPECTRUM.map((index) => (
        <button
          key={index}
          type="button"
          role="radio"
          aria-label={PROJECT_ICONS.colours[index]}
          aria-checked={value === index}
          onPointerEnter={() => onHover?.(index)}
          onFocus={() => onHover?.(index)}
          onClick={() => onPick(index)}
          className={cx("new-project-swatch size-3.5 shrink-0 cursor-pointer rounded-capsule outline-none focus-visible:focus-ring", TAGS[index])}
        />
      ))}
    </div>
  );
}

/** A candidate's 16 mark: a folder, GitHub's, or its own badge. */
export function CandidateIcon({ candidate }: { candidate: Candidate }) {
  if (candidate.project) return <ProjectBadge id={candidate.project.id} name={candidate.project.name} icon={candidate.project.icon} size="size-4 text-badge" />;
  if (candidate.kind === "github" || candidate.kind === "clone") return <BrandMark brand="github" className="size-icon-sm shrink-0 text-faint-foreground" />;
  return <Folder className="size-icon-sm shrink-0 text-faint-foreground" />;
}

const CHIP = "flex h-6 shrink-0 cursor-pointer items-center rounded-capsule text-xs text-muted-foreground hover:bg-fill-hover hover:text-foreground aria-pressed:bg-fill-active aria-pressed:font-semibold aria-pressed:text-foreground";

/** The GitHub accounts signed in here, as their pictures: one keeps the list to what it sees and opens to its name, All shows everyone's. */
function Accounts({ owners, value, onPick }: { owners: [string, number][]; value: string | null; onPick: (owner: string | null) => void }) {
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    strip.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [value]);
  return (
    <div ref={strip} role="group" aria-label={ADD_WORDS.accounts} className="hide-scrollbar flex shrink-0 items-center gap-1 overflow-x-auto px-2 pb-1 motion-safe:scroll-smooth">
      <button type="button" tabIndex={-1} aria-pressed={value === null} className={cx(CHIP, "bg-fill px-2.25")} onClick={() => onPick(null)}>
        {ADD_WORDS.all}
      </button>
      {owners.map(([login, count]) => (
        <Tooltip key={login}>
          <TooltipTrigger render={<button type="button" tabIndex={-1} aria-label={login} aria-pressed={value === login} className={cx(CHIP, value !== login && "opacity-75 hover:opacity-100")} onClick={() => onPick(login)} />}>
            <Avatar login={login} size="size-6" untitled />
            <span className="bar-item" data-open={value === login || undefined}>
              <span className="min-w-0 overflow-hidden whitespace-nowrap">
                <span className="ps-1.25 pe-2.25">{login}</span>
              </span>
            </span>
          </TooltipTrigger>
          <TooltipContent side="bottom">
            {login}
            <span className="ms-2 text-faint-foreground">{count}</span>
          </TooltipContent>
        </Tooltip>
      ))}
    </div>
  );
}

export function NextSpace({ initial, next, active, offline, onPreview, onCancel }: {
  /** What the field starts with: a door's typed path or name. */
  initial: string;
  /** The colour a new project takes. */
  next: number;
  active: boolean;
  offline: boolean;
  /** The colour the chosen row would take, for the window. */
  onPreview: (tint: number) => void;
  onCancel: () => void;
}) {
  const [query, setQuery] = useState(initial);
  const [picked, setPicked] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [account, setAccount] = useState<string | null>(null);
  const { sections, order, owners, note, loading } = useCandidates(query, true, account);
  const owner = owners.some(([login]) => login === account) ? account : null;
  const narrow = (to: string | null) => (setAccount(to), setPicked(null), field.current?.focus());
  const chosen = order.find((each) => each.key === picked) ?? order[0];
  const tint = tintFor(chosen, next);
  const typed = query.trim();
  const preview = useEffectEvent(() => onPreview(tint));
  useEffect(() => {
    if (!active) return;
    preview();
    previewing.set(chosen?.name ?? null);
  }, [active, tint, chosen?.name]);
  useEffect(() => () => previewing.set(null), []);
  useEffect(() => {
    if (!active) return previewing.set(null);
    // Not scrolled into view: the track slides it in.
    const frame = requestAnimationFrame(() => field.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [active]);
  useEffect(() => {
    if (chosen) list.current?.querySelector(`[data-key="${CSS.escape(chosen.key)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [chosen?.key]);

  const add = (each: Candidate) => {
    if (offline) return;
    const from = list.current?.querySelector(`[data-key="${CSS.escape(each.key)}"] [data-name]`)?.getBoundingClientRect();
    void addAndLand(each, tintFor(each, next), from);
  };
  const empty = () => !offline && setProblem(startEmpty(typed, next));
  const choose = () => void daemonSource.pick().then((path) => void (path && openFolders([path])));

  return (
    <div className="flex h-full min-h-0 flex-col gap-1.5">
      <div className="flex h-nav-row shrink-0 items-center gap-2 ps-2 pe-0.5">
        {chosen ? (
          <ProjectBadge id={chosen.project?.id} name={chosen.name} icon={`tag:${tint}`} size="size-4 text-badge" />
        ) : (
          <span aria-hidden className="flex size-4 shrink-0 items-center justify-center rounded-badge border border-dashed border-faint-foreground text-faint-foreground">
            <Plus className="size-3" />
          </span>
        )}
        <input
          ref={field}
          value={query}
          spellCheck={false}
          autoComplete="off"
          placeholder={ADD_WORDS.field}
          aria-label={ADD_WORDS.field}
          onChange={(event) => (setQuery(event.target.value), setPicked(null), setProblem(null))}
          onKeyDown={(event) => {
            const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
            if (step && order.length > 0) {
              event.preventDefault();
              setPicked(order[(order.indexOf(chosen!) + step + order.length) % order.length]!.key);
            } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              if (chosen) add(chosen);
              else if (typed) empty();
            } else if (event.key === "Tab" && owners.length > 1) {
              // Tab walks the accounts; past the last, and back before All, it leaves the field as ever.
              const walk = [null, ...owners.map(([login]) => login)];
              const to = walk.indexOf(owner) + (event.shiftKey ? -1 : 1);
              if (to < 0 || to >= walk.length) return;
              event.preventDefault();
              narrow(walk[to]!);
            } else if (event.key === "Escape") {
              event.preventDefault();
              onCancel();
            }
          }}
          className="h-full min-w-0 flex-1 bg-transparent text-xs font-semibold outline-none placeholder:text-faint-foreground"
        />
      </div>
      <div ref={list} className="scroll-edge-fade hide-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto">
        {offline && <p className="px-2 py-1 text-xs text-faint-foreground">{ADD_WORDS.offline}</p>}
        {sections.map(([title, items]) => {
          // One account's with none left by that name still shows the accounts, to choose another.
          const accounts = title === ADD_WORDS.github && owners.length > 1 && (items.length > 0 || owner !== null);
          return (
          <section key={title} className="flex flex-col gap-px">
            {title && (items.length > 0 || accounts || (title === ADD_WORDS.here && loading) || (title === ADD_WORDS.github && note)) && <p className="px-2 pt-2.5 pb-1 text-2xs font-semibold text-faint-foreground">{title}</p>}
            {title === ADD_WORDS.here && loading && [0, 1].map((each) => <Skeleton key={each} className="mx-2 h-5" />)}
            {title === ADD_WORDS.github && note && <p className="px-2 pb-1 text-xs text-faint-foreground">{note}</p>}
            {accounts && <Accounts owners={owners} value={owner} onPick={narrow} />}
            {items.map((each) => (
              <NavRow
                key={each.key}
                data-key={each.key}
                data-active={each === chosen || undefined}
                tabIndex={-1}
                onPointerMove={() => each !== chosen && setPicked(each.key)}
                onClick={() => add(each)}
              >
                <CandidateIcon candidate={each} />
                <span data-name className="min-w-0 truncate">{labelOf(each)}</span>
                <span className="flex-1" />
                <span className="shrink-0 text-2xs text-faint-foreground">{each.hint}</span>
              </NavRow>
            ))}
          </section>
          );
        })}
        {order.length === 0 && !loading && typed && (
          <div className="flex flex-col gap-0.5 px-2 pt-3">
            <p className="text-label font-semibold">{ADD_WORDS.nothing}</p>
            <p className="text-xs text-faint-foreground">{ADD_WORDS.nothingLine}</p>
          </div>
        )}
      </div>
      <ErrorLine error={problem} className="px-2 text-xs" />
      <div className="flex shrink-0 flex-col gap-px border-t border-divider pt-1.5">
        <NavRow className="text-muted-foreground" onClick={choose}>
          <Folder />
          <span className="flex-1">{ADD_WORDS.choose}</span>
          <Kbd>⇧⌘O</Kbd>
        </NavRow>
        <NavRow className="text-muted-foreground" onClick={() => (typed ? empty() : field.current?.focus())}>
          <FolderPlus />
          <span className="min-w-0 truncate">{typed && order.length === 0 ? ADD_WORDS.startNamed(typed) : ADD_WORDS.empty}</span>
        </NavRow>
      </div>
    </div>
  );
}

/**
 * Under a new space's header: what its add is doing, git's name and email when it asks, or why it failed with Retry
 * and Remove; once added, its colour and rename until Done.
 */
export function AddStrip({ project, tuning, onDone }: { project: Shown; tuning: boolean; onDone: () => void }) {
  const task = useTask(project.id);
  const [who, setWho] = useState<GitIdentity | null>(null);
  const [busy, setBusy] = useState(false);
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
          <>
            <AskIdentity who={ask} onChange={setWho} busy={busy} />
            <button
              type="button"
              disabled={busy || !ask.name.trim() || !ask.email.trim()}
              className="new-project-go h-7 cursor-pointer rounded-control text-xs font-semibold"
              onClick={() => (setBusy(true), void retryAdd(project.id, ask).finally(() => setBusy(false)))}
            >
              {ADD_WORDS.add}
            </button>
          </>
        )}
        {task.error && (
          <>
            <ErrorLine error={task.error} className="text-xs" />
            <div className="flex gap-1.5">
              <button type="button" className="new-project-go h-7 flex-1 cursor-pointer rounded-control text-xs font-semibold" onClick={() => void retryAdd(project.id)}>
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
  return tuning && !project.pending ? <TuneStrip project={project} onDone={onDone} /> : null;
}

/** A space just added: its colour, the window taking each as it's pointed at, and its rename, until Done. */
function TuneStrip({ project, onDone }: { project: Shown; onDone: () => void }) {
  const { setTintOverride } = useSidebar();
  useEffect(() => () => setTintOverride(null), [setTintOverride]);
  return (
    <div data-add-strip className="flex shrink-0 flex-col gap-1.5 rounded-control bg-fill px-2.25 py-2">
      <div className="flex items-center gap-2 text-2xs text-faint-foreground">
        <span className="flex-1">{ADD_WORDS.colour}</span>
        <button type="button" className="cursor-pointer rounded-control text-xs font-semibold text-link focus-visible:focus-ring" onClick={onDone}>
          {ADD_WORDS.done}
        </button>
      </div>
      <ColourDots value={tintOf(project)} onHover={setTintOverride} onPick={(next) => void setProject(project as Project, { icon: `tag:${next}` }, ["--icon", `tag:${next}`])} />
      <button type="button" className="cursor-pointer self-start rounded-control text-xs text-muted-foreground hover:text-foreground focus-visible:focus-ring" onClick={() => askProjectRename(project)}>
        {ADD_WORDS.rename}
      </button>
    </div>
  );
}
