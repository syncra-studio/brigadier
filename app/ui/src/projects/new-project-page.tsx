import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";

import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { showToast } from "../components/toast";
import { useDaemon } from "../daemon";
import { Desktop, FolderPlus } from "../icons";
import { errorText } from "../onboarding/api";
import { HERE } from "../onboarding/parts";
import { AskIdentity, baseName, nativePath, shortPath } from "../onboarding/sources";
import { BrandMark } from "../settings/plugins-marks";
import { tintOf } from "../sidebar/row";
import { SHORTHAND } from "../../../shared/projects";
import { cloneUrl, folderFromUrl, folderProblem } from "./clone";
import { IconPicker } from "./icon-picker";
import { ColourSwatches, CreateFooter, EmptyDetails, FolderList, GitHubList, NewProjectArt, SourceRow } from "./new-project-parts";
import { newProjectId, type Project, useProjects } from "./projects";
import { daemonSource, type FolderCheck, type GitHub, type GitIdentity, type Source } from "./store";

/*
 * New project (Option A): a sidebar page in place of a dialog. Name + icon picker, three in-place
 * source rows (On this Mac, From GitHub, Start empty), colour dots that preview the window tint on
 * hover and keep the picked one, and a tinted Create button that lands in the new space.
 */

const TINT_ORDER = [4, 2, 7, 5, 6, 8, 9, 1, 0, 3] as const;

/** Picks the first unused project colour index (0–9, matching `TAGS` / `data-tint`), falling back to Sky (4). */
export function nextProjectTint(projects: readonly Pick<Project, "name" | "icon">[]): number {
  const used = new Set(projects.map((each) => tintOf({ id: "", folder: "", ...each })));
  return TINT_ORDER.find((index) => !used.has(index)) ?? 4;
}

type Section = "folder" | "clone" | "new";
type PickedSource =
  | { kind: "folder"; path: string; plain?: boolean; existingId?: string; existingName?: string }
  | { kind: "clone"; repo: string; account?: string };
type EffectiveSource = PickedSource | { kind: "new"; path: string };

const prettify = (slug: string) => slug.replace(/[-_]+/g, " ").replace(/\b\w/g, (ch) => ch.toUpperCase());

export type NewProjectPageProps = {
  /** Called on Cancel or Escape. */
  onCancel: () => void;
  /** Called with the created (or already-added) project's id on success. */
  onDone: (projectId: string) => void;
  /**
   * Called with the active colour index (0–9, matching `TAGS` / `data-tint`) on mount,
   * colour hover, and colour pick; called with `null` on unmount so the window restores
   * the active space's tint.
   */
  onTintChange?: (tint: number | null) => void;
  /** Initial colour index (0–9); defaults to `nextProjectTint(projects)`. */
  initialTint?: number;
  /** Optional initial folder path (e.g. from ⇧⌘O on a plain or missing folder). */
  initialPath?: string;
  /** Defaults to `daemonSource`. */
  source?: Source;
  /** Defaults to the daemon's connection state. */
  offline?: boolean;
  /** Optional clone progress percentage (0–100) when reported. */
  cloneProgress?: number | null;
  className?: string;
};

export function NewProjectPage({
  onCancel,
  onDone,
  onTintChange,
  initialTint,
  initialPath = "",
  source = daemonSource,
  offline: offlineProp,
  cloneProgress = null,
  className,
}: NewProjectPageProps) {
  const { daemon } = useDaemon();
  const offline = offlineProp ?? daemon === null;
  const online = !offline;
  const projects = useProjects() ?? [];

  const [colour, setColour] = useState<number>(() => initialTint ?? nextProjectTint(projects));
  const [hoveredColour, setHoveredColour] = useState<number | null>(null);
  const activeTint = hoveredColour ?? colour;

  const [name, setName] = useState("");
  const [touched, setTouched] = useState(false);
  const [customIcon, setCustomIcon] = useState("");
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [iconOpen, setIconOpen] = useState(false);

  const [open, setOpen] = useState<Section | null>(null);
  const [picked, setPicked] = useState<PickedSource | null>(null);
  const [pickedParent, setPickedParent] = useState<string | null>(null);
  const [byHand, setByHand] = useState<string[]>([]);
  const [plainPaths, setPlainPaths] = useState<string[]>([]);

  const [history, setHistory] = useState<{ found: string[]; parent: string } | null>(null);
  const [github, setGitHub] = useState<GitHub | null>(null);
  const [who, setWho] = useState<GitIdentity | null>(null);
  const [busy, setBusy] = useState<"adding" | "cloning" | "creating" | "picking" | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Keep ids across retries so a clone or new project isn't created twice [D168].
  const [madeId, setMadeId] = useState<string | null>(null);
  const [clonedIds, setClonedIds] = useState<Record<string, string>>({});

  const nameRef = useRef<HTMLInputElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const collapseTimer = useRef<number | null>(null);
  const parent = pickedParent ?? history?.parent ?? "~/Development/";

  // Preview the hovered/picked tint on the window and restore it on unmount.
  const tintCallback = useRef(onTintChange);
  tintCallback.current = onTintChange;
  useEffect(() => {
    tintCallback.current?.(activeTint);
  }, [activeTint]);
  useEffect(() => () => tintCallback.current?.(null), []);

  // Revoke any object URL created for an image preview.
  const previewRef = useRef<string | null>(null);
  useEffect(() => {
    const prev = previewRef.current;
    previewRef.current = previewUrl;
    if (prev && prev !== previewUrl) URL.revokeObjectURL(prev);
  }, [previewUrl]);
  useEffect(() => () => { if (previewRef.current) URL.revokeObjectURL(previewRef.current); }, []);
  useEffect(() => () => { if (collapseTimer.current !== null) clearTimeout(collapseTimer.current); }, []);

  // Focus the Name field without scrolling a horizontally animating sidebar track.
  useEffect(() => {
    const frame = requestAnimationFrame(() => nameRef.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, []);

  // Load warmed history and GitHub repositories once online.
  useEffect(() => {
    if (!online) return;
    let live = true;
    const failed = (cause: unknown) => live && setError(errorText(cause));
    if (!history) source.history().then((read) => live && setHistory(read), (cause) => (failed(cause), live && setHistory({ found: [], parent: "~/Development/" })));
    if (!github) source.github().then((answer) => live && setGitHub(answer), failed);
    return () => {
      live = false;
    };
  }, [online, source]);

  const existingByFolder = useMemo(() => new Map(projects.map((each) => [each.folder, each])), [projects]);

  const takeSource = (next: PickedSource) => {
    setPicked(next);
    setWho(null);
    setError(null);
    if (!touched) {
      if (next.kind === "folder") setName(next.existingName ?? prettify(baseName(next.path)));
      else setName(prettify(folderFromUrl(next.repo)));
    }
    if (collapseTimer.current !== null) clearTimeout(collapseTimer.current);
    collapseTimer.current = window.setTimeout(() => setOpen(null), 260);
  };

  const applyCheck = (check: FolderCheck) => {
    if (check.kind === "invalid") return setError(check.reason);
    if (check.kind === "missing") {
      const short = shortPath(check.path).replace(/\/+$/, "");
      const cut = short.lastIndexOf("/") + 1;
      setPicked(null);
      setPickedParent(short.slice(0, cut));
      setName(short.slice(cut));
      setTouched(true);
      setOpen("new");
      return;
    }
    const path = check.kind === "repo" ? check.repo : check.path;
    const existingId = check.kind === "plain" ? null : check.project_id;
    const plain = check.kind === "plain";
    setByHand((all) => (all.includes(path) ? all : [path, ...all]));
    if (plain) setPlainPaths((all) => (all.includes(path) ? all : [...all, path]));
    takeSource({
      kind: "folder",
      path,
      plain,
      existingId: existingId ?? undefined,
      existingName: existingId ? check.name : undefined,
    });
  };

  const inspectInitial = useEffectEvent((path: string) => source.check(path).then(applyCheck, (cause: unknown) => setError(errorText(cause))));
  useEffect(() => {
    if (initialPath && online) void inspectInitial(initialPath);
  }, [initialPath, online]);

  const chooseFolder = async () => {
    setError(null);
    setBusy("picking");
    try {
      const chosen = await source.pick();
      if (chosen) applyCheck(await source.check(chosen));
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  const chooseParent = () =>
    source.pick(parent).then(
      (chosen) => chosen && setPickedParent(`${shortPath(chosen).replace(/\/+$/, "")}/`),
      (cause: unknown) => setError(errorText(cause)),
    );

  // Deduplicated folder list: picked by hand, unadded history, then existing projects (tagged Added).
  const folderPaths = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const path of [...byHand, ...(history?.found ?? []), ...projects.map((each) => each.folder)]) {
      if (!seen.has(path)) {
        seen.add(path);
        out.push(path);
      }
    }
    return out;
  }, [byHand, history, projects]);

  const trimmedName = name.trim();
  const effective: EffectiveSource | null = useMemo(() => {
    if (picked) return picked;
    if (trimmedName) return { kind: "new", path: `${parent}${trimmedName}` };
    return null;
  }, [picked, trimmedName, parent]);

  const nameIssue = effective?.kind === "new" ? folderProblem(trimmedName) : null;
  const needsInit = Boolean(effective && (effective.kind === "new" || (effective.kind === "folder" && effective.plain && !effective.existingId)));
  const existingMatch =
    effective?.kind === "folder"
      ? effective.existingId
        ? { id: effective.existingId, name: effective.existingName ?? baseName(effective.path) }
        : existingByFolder.get(effective.path)
      : undefined;
  const working = busy === "adding" || busy === "cloning" || busy === "creating";
  const identityIncomplete = needsInit && who !== null && !(who.name.trim() && who.email.trim());
  const canSubmit = online && !working && Boolean(effective) && !nameIssue && !identityIncomplete;
  const displayName = trimmedName || (effective?.kind === "clone" ? folderFromUrl(effective.repo) : effective ? baseName(effective.path) : "");

  const submit = async () => {
    if (!canSubmit || !effective) return;
    if (existingMatch) {
      onDone(existingMatch.id);
      return;
    }
    setError(null);
    setBusy(effective.kind === "clone" ? "cloning" : effective.kind === "new" ? "creating" : "adding");

    const dest = effective.kind === "clone" ? `${parent}${folderFromUrl(effective.repo)}` : effective.path;
    if (needsInit) {
      try {
        const known = await source.identity(dest);
        if (!known.set) {
          if (!who) {
            setWho(known);
            setBusy(null);
            return;
          }
          await source.identity(dest, who.name, who.email);
        }
        setWho(null);
      } catch (cause) {
        setError(errorText(cause));
        setBusy(null);
        return;
      }
    }

    let id: string;
    try {
      if (effective.kind === "folder") {
        id = newProjectId();
        await source.add(id, effective.path, effective.plain ? "here" : undefined);
      } else if (effective.kind === "clone") {
        const from = effective.repo.replace(/\.git$/i, "");
        id = clonedIds[effective.repo] ?? newProjectId();
        if (!projects.some((each) => each.id === id)) {
          setClonedIds((all) => ({ ...all, [effective.repo]: id }));
          const byName = SHORTHAND.test(from) && !(github && "gh" in github);
          await source.clone(id, byName ? from : cloneUrl(effective.repo), dest, byName, effective.account);
        }
      } else {
        id = madeId ?? newProjectId();
        if (!projects.some((each) => each.id === id)) {
          setMadeId(id);
          await source.add(id, dest, "new");
        }
      }
    } catch (cause) {
      setError(errorText(cause));
      setBusy(null);
      return;
    }

    // Apply chosen display name (when different from the folder name) and icon/colour.
    const defaultName = baseName(dest);
    const iconValue = customIcon || `tag:${colour}`;
    const customName = trimmedName && trimmedName !== defaultName ? trimmedName : undefined;
    try {
      await source.customize?.(id, { name: customName, icon: iconValue });
    } catch (cause) {
      showToast(`Couldn't save project appearance: ${errorText(cause)}`, { tone: "error" });
    }

    setBusy(null);
    showToast(`${displayName || defaultName} is ready`);
    onDone(id);
  };

  // Esc cancels (unless the icon popover is open); Enter creates (unless a button or highlighted list row owns it).
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing) return;
    if (event.key === "Escape") {
      if (iconOpen || working) return;
      event.preventDefault();
      onCancel();
      return;
    }
    if (event.key === "Enter") {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("[data-own-enter], button, [role='listbox']")) return;
      event.preventDefault();
      void submit();
    }
  });
  useEffect(() => {
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);

  const toggleSection = (section: Section) => {
    const next = open === section ? null : section;
    setOpen(next);
    setError(null);
    if (section === "new") {
      setPicked(null);
      if (!trimmedName) setTimeout(() => nameRef.current?.focus({ preventScroll: true }), 50);
    }
    if (next === "clone") setTimeout(() => searchRef.current?.focus({ preventScroll: true }), 120);
  };

  const verb = effective?.kind === "clone" ? "Clone" : effective?.kind === "new" ? "Create" : "Add";
  const buttonLabel = working
    ? busy === "cloning"
      ? typeof cloneProgress === "number" ? `Cloning… ${Math.round(cloneProgress)}%` : "Cloning…"
      : busy === "creating" ? "Creating…" : "Adding…"
    : !effective || nameIssue ? "Create project" : existingMatch ? `Open ${existingMatch.name}` : `${verb} ${displayName}`;

  const hint = !online
    ? "Daemon not reachable · reconnecting…"
    : nameIssue ? ""
    : !effective ? "Name it, or pick where it comes from"
    : existingMatch ? "That folder is already a project"
    : effective.kind === "new" ? `Empty, with git, in ${nativePath(parent)}`
    : effective.kind === "clone" ? `Into ${nativePath(`${parent}${folderFromUrl(effective.repo)}`)}`
    : effective.plain ? `Starts git in ${shortPath(effective.path)}` : shortPath(effective.path);

  return (
    <div data-tint={activeTint} className={cx("new-project-tint flex h-full min-h-0 flex-col px-1.5 pt-3 pb-1 text-foreground", className)}>
      <div className="hide-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto px-0.5">
        <div className="mt-1 mb-2.5 flex justify-center"><NewProjectArt /></div>
        <h1 className="text-center text-base font-semibold tracking-section text-foreground">New project</h1>
        <p className="mx-2 mt-1 mb-4 text-center text-xs text-muted-foreground">A folder, a repo or a fresh start,<br />each with its own sessions.</p>

        {/* Project name + icon picker */}
        <div className="flex h-8.5 shrink-0 items-center gap-1.5 rounded-control bg-fill ps-1 pe-2 transition-shadow focus-within:ring-1 focus-within:ring-input">
          <IconPicker id="" name={trimmedName || "N"} icon={customIcon || null} colour={colour} hideColours previewUrl={previewUrl} resetLabel="Initials" disabled={working} triggerClassName="size-6 rounded-sm hover:bg-fill-hover" onChange={setCustomIcon} onPreviewUrl={setPreviewUrl} onOpenChange={setIconOpen} />
          <input
            ref={nameRef}
            value={name}
            disabled={working}
            spellCheck={false}
            autoComplete="off"
            maxLength={80}
            placeholder="Project name"
            aria-label="Project name"
            onChange={(event) => (setName(event.target.value), setTouched(Boolean(event.target.value)), setError(null))}
            className="h-full min-w-0 flex-1 cursor-text bg-transparent text-label text-foreground outline-none placeholder:text-placeholder"
          />
        </div>
        <ErrorLine error={nameIssue} className="mt-1 px-1 text-xs" />

        {/* Three in-place source rows */}
        <div className="mt-3.5 mb-1.5 px-1 text-2xs text-faint-foreground">Comes from</div>
        <div className="flex flex-col gap-1">
          <SourceRow icon={<Desktop />} label={`On ${HERE}`} value={effective?.kind === "folder" ? baseName(effective.path) : undefined} open={open === "folder"} picked={effective?.kind === "folder"} disabled={working} onToggle={() => toggleSection("folder")}>
            <FolderList loading={history === null} paths={folderPaths} existingByFolder={existingByFolder} selectedPath={picked?.kind === "folder" ? picked.path : undefined} picking={busy === "picking"} disabled={working} online={online} onSelect={(path, existing) => takeSource({ kind: "folder", path, plain: plainPaths.includes(path), existingId: existing?.id, existingName: existing?.name })} onChoose={() => void chooseFolder()} />
          </SourceRow>
          <SourceRow icon={<BrandMark brand="github" />} label="From GitHub" value={effective?.kind === "clone" ? folderFromUrl(effective.repo) : undefined} open={open === "clone"} picked={effective?.kind === "clone"} disabled={working} onToggle={() => toggleSection("clone")}>
            <GitHubList github={github} searchRef={searchRef} selectedRepo={picked?.kind === "clone" ? picked.repo : undefined} disabled={working} onSelect={(repo, account) => takeSource({ kind: "clone", repo, account })} />
          </SourceRow>
          <SourceRow icon={<FolderPlus />} label="Start empty" value={effective?.kind === "new" ? nativePath(parent) : undefined} open={open === "new"} picked={effective?.kind === "new"} disabled={working} onToggle={() => toggleSection("new")}>
            <EmptyDetails parent={parent} disabled={working} online={online} onChooseParent={() => void chooseParent()} />
          </SourceRow>
        </div>

        <ColourSwatches colour={colour} activeTint={activeTint} disabled={working} onHover={setHoveredColour} onPick={setColour} />
        {needsInit && who && <div className="mt-3"><AskIdentity who={who} onChange={setWho} busy={working} /></div>}
        <ErrorLine error={error} className="mt-2 px-1 text-xs" />
      </div>

      <CreateFooter hint={hint} label={buttonLabel} canSubmit={canSubmit} working={working} cloning={busy === "cloning"} existing={Boolean(existingMatch)} cloneProgress={cloneProgress} onSubmit={() => void submit()} onCancel={onCancel} />
    </div>
  );
}
