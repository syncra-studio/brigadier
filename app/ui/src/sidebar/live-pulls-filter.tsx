import { type ReactNode, type RefObject, useEffect, useId, useRef, useState } from "react";

import { openLink } from "../browser/links";
import { openPeek, type PeekPlace } from "../browser/peek";
import { Button } from "../components/button";
import { Input } from "../components/input";
import { Popover, PopoverContent } from "../components/popover";
import { Select } from "../components/select";
import { Switch } from "../components/switch";
import { spacingPx } from "../components/tooltip";
import { useDaemonProjects, useOnline } from "../daemon";
import { Eye } from "../icons";
import { store } from "../onboarding/api";
import { fetchScopes, type Scopes, scopesCache } from "../pull-requests/sections";
import { SearchField } from "../settings/archived-toolbar";
import { Login } from "../settings-panel/parts";
import { HOME } from "../shell/tab-store";
import { useStored } from "./sidebar";
import { newFolder, type PullPrefsPatch, restorePulls, setPullsPrefs, useSpaces } from "./spaces";
import { inPullRepos, normalizePullStates, PULL_FILTERS, PULL_PREFS, PULL_STATES, pullHosts } from "../../../shared/live-folders";
import { pastedPrUrl, pastedRef } from "../../../shared/prs";
import type { PullFolderPrefs, PullState } from "../../../shared/spaces";

/*
 * Creating and editing a Pull requests live folder's filters: search (with host qualifiers and pasted PR links opening in
 * Peek), role, states (open, closed, merged), drafts, project and account. Each host's unsupported controls stay hidden.
 */

const SPACE_SCOPE = "";
const ALL_SCOPE = "all";

/** Opens a PR link directly in Peek (with `among` for stepping and its folder's `place`), falling back to `openLink` where a window has no Peek host. */
export const openPrInPeek = (url: string, among: readonly string[] = [url], place?: PeekPlace): void =>
  void (openPeek(url, HOME, among, place) || openLink(url, { among, inApp: true }));

/** The project a folder's PR is of, for the profile it opens on: the folder's picked one, else the one with its repository, those in its space (`inside`) first. */
export function projectOfPr(url: string, prefs: PullFolderPrefs, scopes: Scopes | null, inside: ReadonlySet<string>): string | null {
  if (prefs.project && prefs.project !== ALL_SCOPE) return prefs.project;
  const ref = pastedRef(url);
  const matching = ref ? (scopes?.projects.filter((each) => inPullRepos(ref, each.repos)) ?? []) : [];
  return (matching.find((each) => inside.has(each.id)) ?? matching[0])?.id ?? null;
}

/** Signed-in accounts and each project's connected repositories, cached across launches and refreshed on project changes. */
export function useLiveScopes(on: boolean): Scopes | null {
  const online = useOnline();
  const projects = useDaemonProjects();
  const [stored, setStored] = useStored<Scopes | null>("pullRequests.scopes", null);
  const shown = scopesCache?.value ?? stored;
  const ids = (projects ?? []).map((each) => each.id).join(" ");
  const fresh = Boolean(shown && (projects ?? []).some((each) => !shown.projects.some((one) => one.id === each.id)));
  useEffect(() => {
    if (!on || !online) return;
    let live = true;
    void fetchScopes(fresh).then((next) => {
      if (live && next) setStored(next);
    });
    return () => {
      live = false;
    };
  }, [on, online, ids, fresh, setStored]);
  return shown;
}

/** Whether `prefs` narrows or changes the default open-involved folder. */
export function isPullsFiltered(prefs: PullFolderPrefs): boolean {
  const states = normalizePullStates(prefs.states);
  return (
    prefs.filter !== PULL_PREFS.filter ||
    !prefs.includeDrafts ||
    states.length !== 1 ||
    states[0] !== "open" ||
    Boolean(prefs.query?.trim()) ||
    Boolean(prefs.project) ||
    Boolean(prefs.account)
  );
}

/** Compact label-and-control row inside the filter popover. */
function FilterRow({ label, htmlFor, children }: { label: string; htmlFor?: string; children: ReactNode }) {
  return (
    <div className="flex min-h-8 items-center justify-between gap-3">
      {htmlFor ? (
        <label htmlFor={htmlFor} className="cursor-pointer text-label text-foreground">
          {label}
        </label>
      ) : (
        <span className="text-label text-foreground">{label}</span>
      )}
      {children}
    </div>
  );
}

/** A switch row with its label bound to the switch. */
function SwitchFilterRow({ label, checked, disabled, onChange }: { label: string; checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void }) {
  const id = useId();
  return (
    <FilterRow label={label} htmlFor={id}>
      <Switch id={id} checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </FilterRow>
  );
}

/**
 * Filter controls for a Pull requests live folder, shared between creating a new folder, editing an existing folder's
 * filters from its menu, and editing a favorited tile's filters inside its dropdown list.
 */
export function PullsFilterForm({
  space,
  prefs,
  scopes,
  onPatch,
  onRestore,
  onClose,
  container,
  live = true,
}: {
  space: string;
  prefs: PullFolderPrefs;
  scopes: Scopes | null;
  onPatch: (patch: PullPrefsPatch) => void;
  onRestore?: () => void;
  onClose?: () => void;
  /** Portal container inside the host popover so picking a Select option never triggers outside-click dismiss. */
  container?: RefObject<HTMLElement | null>;
  /** True when edits save live (debounces typed search); false in the Create form. */
  live?: boolean;
}) {
  const projects = useDaemonProjects();
  const { ofProject } = useSpaces();
  const [typed, setTyped] = useState(prefs.query ?? "");
  useEffect(() => setTyped(prefs.query ?? ""), [prefs.query]);

  // Debounce typed search when saving live so each keystroke doesn't fire a daemon write and host search.
  useEffect(() => {
    if (!live) return;
    const trimmed = typed.trim();
    if (trimmed === (prefs.query ?? "").trim()) return;
    const wait = setTimeout(() => onPatch({ query: trimmed }), 400);
    return () => clearTimeout(wait);
  }, [typed, live]);

  const states = normalizePullStates(prefs.states);
  const inside = new Set((projects ?? []).filter((each) => ofProject(each) === space).map((each) => each.id));
  const allProjects = scopes?.projects ?? [];
  const connected = allProjects.filter((each) => each.repos.length > 0).toSorted((a, b) => Number(inside.has(b.id)) - Number(inside.has(a.id)));
  const pickedProject = prefs.project && prefs.project !== ALL_SCOPE ? allProjects.find((each) => each.id === prefs.project) : undefined;
  // "All repositories" runs an account-wide search that can include hosts outside local projects.
  const targetProjects =
    prefs.project === ALL_SCOPE
      ? []
      : pickedProject
        ? [pickedProject]
        : allProjects.filter((each) => inside.has(each.id));
  const hosts = pullHosts(targetProjects);

  // Merged PRs are never drafts on any host.
  const supportsDrafts = states.includes("open") || states.includes("closed");
  // Bitbucket search filters title/branch/id and ignores label: qualifiers.
  const searchLabel =
    hosts.size === 1 && hosts.has("bitbucket")
      ? "Search title, branch, or paste a PR link"
      : hosts.size === 1 && hosts.has("gitlab")
        ? "Search, label:bug, or paste an MR link"
        : "Search, label:bug, or paste a PR link";

  const projectValue = prefs.project === ALL_SCOPE ? ALL_SCOPE : pickedProject ? pickedProject.id : SPACE_SCOPE;
  const projectOptions = [
    { value: SPACE_SCOPE, label: "This space" },
    { value: ALL_SCOPE, label: "All repositories" },
    ...connected.map((each) => ({ value: each.id, label: each.name, hint: each.repos.join(", ") })),
    ...(pickedProject && !pickedProject.repos.length ? [{ value: pickedProject.id, label: pickedProject.name, hint: "No connected git host repository" }] : []),
  ];

  const accounts = scopes?.accounts ?? [];
  const showAccount = accounts.length > 1 || Boolean(prefs.account);
  const accountValue = prefs.account ?? ALL_SCOPE;
  const accountOptions = [
    { value: ALL_SCOPE, label: "All accounts" },
    ...accounts.map((login) => ({ value: login, label: <Login login={login} /> })),
    ...(prefs.account && !accounts.includes(prefs.account) ? [{ value: prefs.account, label: <Login login={prefs.account} />, hint: "Saved account" }] : []),
  ];

  const toggleState = (state: PullState, on: boolean) => {
    const next = on ? normalizePullStates([...states, state]) : states.filter((each) => each !== state);
    if (next.length === 0) return;
    onPatch({ states: next });
  };

  const dismissed = Object.keys(prefs.dismissed).length;
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex">
        <SearchField
          label={searchLabel}
          value={typed}
          onChange={(value) => {
            const url = pastedPrUrl(value);
            if (url) {
              onClose?.();
              openPrInPeek(url, [url], { account: prefs.account, space, project: projectOfPr(url, prefs, scopes, inside) });
              return;
            }
            setTyped(value);
            if (!live || value === "") onPatch({ query: value.trim() });
          }}
        />
      </div>
      <FilterRow label="Show">
        <Select label="Show" value={prefs.filter} onChange={(filter) => onPatch({ filter })} options={PULL_FILTERS} container={container} className="max-w-40" />
      </FilterRow>
      <div className="flex flex-col border-t border-divider pt-2">
        <span className="pb-1 text-xs text-muted-foreground">States</span>
        {PULL_STATES.map((each) => {
          const on = states.includes(each.value);
          return <SwitchFilterRow key={each.value} label={each.label} checked={on} disabled={on && states.length === 1} onChange={(next) => toggleState(each.value, next)} />;
        })}
        {supportsDrafts && <SwitchFilterRow label="Show drafts" checked={prefs.includeDrafts} onChange={(includeDrafts) => onPatch({ includeDrafts })} />}
      </div>
      <div className="flex flex-col gap-1 border-t border-divider pt-2">
        <FilterRow label="Project">
          <Select
            label="Project"
            value={projectValue}
            onChange={(next) => onPatch({ project: next === SPACE_SCOPE ? null : next })}
            options={projectOptions}
            container={container}
            className="max-w-40"
          />
        </FilterRow>
        {showAccount && (
          <FilterRow label="Account">
            <Select
              label="Account"
              value={accountValue}
              onChange={(next) => onPatch({ account: next === ALL_SCOPE ? null : next })}
              options={accountOptions}
              container={container}
              className="max-w-40"
            />
          </FilterRow>
        )}
      </div>
      {onRestore && dismissed > 0 && (
        <div className="border-t border-divider pt-2">
          <Button variant="ghost" size="sm" className="w-full justify-start" onClick={onRestore}>
            <Eye />
            Restore {dismissed} dismissed
          </Button>
        </div>
      )}
    </div>
  );
}

type EditorTarget =
  | { mode: "create"; space: string; anchor: HTMLElement | null }
  | { mode: "edit"; id: string; space: string; name: string; anchor: HTMLElement | null };

const editor = store<EditorTarget | null>(null);

const sidebarAnchor = () => document.querySelector<HTMLElement>('[data-sidebar="sidebar"]');
const folderAnchor = (id: string, space: string) =>
  document.querySelector<HTMLElement>(`[data-sidebar="sidebar"] [data-space-active] [data-folder-id="${CSS.escape(id)}"] [data-folder-head]`) ??
  document.querySelector<HTMLElement>(`[data-sidebar="sidebar"] [data-space-active] [data-auto-pulls="${CSS.escape(space)}"]`) ??
  sidebarAnchor();

/** Opens the New Pull requests live folder popover from the space's Live folder submenu. */
export function openPullsCreator(space: string): void {
  // Opened on the next frame so the closing menu never dismisses the popover.
  requestAnimationFrame(() => editor.set({ mode: "create", space, anchor: sidebarAnchor() }));
}

/** Opens the Filters popover anchored beside an existing Pull requests live folder. */
export function openPullsFilter(id: string, space: string, name: string): void {
  requestAnimationFrame(() => editor.set({ mode: "edit", id, space, name, anchor: folderAnchor(id, space) }));
}

/** Mounted once in the sidebar: hosts the create/edit Pull requests live folder popover. */
export function LivePullsEditor() {
  const target = editor.use();
  const { pullPrefs } = useSpaces();
  const scopes = useLiveScopes(target !== null);
  const popup = useRef<HTMLDivElement>(null);
  const [name, setName] = useState("Pull requests");
  const [draft, setDraft] = useState<PullFolderPrefs>(PULL_PREFS);

  useEffect(() => {
    if (target?.mode === "create") {
      setName("Pull requests");
      setDraft(PULL_PREFS);
    }
  }, [target]);

  if (!target) return null;
  const close = () => editor.set(null);

  if (target.mode === "edit") {
    const prefs = pullPrefs[target.id] ?? PULL_PREFS;
    return (
      <Popover open onOpenChange={(open) => !open && close()}>
        <PopoverContent ref={popup} anchor={target.anchor} side="right" align="start" sideOffset={() => spacingPx() * 4} className="flex w-72 flex-col gap-2.5 p-3">
          <div className="truncate text-sm font-medium">{target.name}</div>
          <PullsFilterForm
            space={target.space}
            prefs={prefs}
            scopes={scopes}
            container={popup}
            onPatch={(patch) => void setPullsPrefs(target.id, patch)}
            onRestore={() => void restorePulls(target.id)}
            onClose={close}
          />
        </PopoverContent>
      </Popover>
    );
  }

  const create = () => {
    const label = name.trim() || "Pull requests";
    void newFolder({ space: target.space, project: null, parent: null, place: Date.now() }, [], { name: label, live: { kind: "pulls" }, prefs: draft });
    close();
  };

  return (
    <Popover open onOpenChange={(open) => !open && close()}>
      <PopoverContent ref={popup} anchor={target.anchor} side="right" align="start" sideOffset={() => spacingPx() * 4} className="flex w-72 flex-col gap-2.5 p-3">
        <div className="text-sm font-medium">New pull requests folder</div>
        <Input
          aria-label="Folder name"
          value={name}
          autoFocus
          maxLength={120}
          onFocus={(event) => event.currentTarget.select()}
          onValueChange={setName}
          onKeyDown={(event) => event.key === "Enter" && (event.preventDefault(), create())}
        />
        <PullsFilterForm
          space={target.space}
          prefs={draft}
          scopes={scopes}
          container={popup}
          live={false}
          onPatch={(patch) => setDraft((prev) => ({ ...prev, ...patch }))}
          onClose={close}
        />
        <div className="flex justify-end gap-1.5 border-t border-divider pt-2">
          <Button variant="ghost" size="sm" onClick={close}>
            Cancel
          </Button>
          <Button size="sm" onClick={create}>
            Create
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
