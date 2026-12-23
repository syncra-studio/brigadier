import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";

import { Button } from "../components/button";
import { CodeEditor } from "../components/code-editor";
import { copyWithToast } from "../components/copy-button";
import { cx } from "../components/cx";
import { Dialog, DialogContent, DialogTitle, SHEET_FRAME } from "../components/dialog";
import { EmptyState } from "../components/empty-state";
import { ErrorLine } from "../components/error-line";
import { TooltipIconButton } from "../components/icon-button";
import { Input } from "../components/input";
import { NavBadge, NavList, NavRow } from "../components/nav";
import { Select } from "../components/select";
import { Switch } from "../components/switch";
import { showToast } from "../components/toast";
import { ProfileDisc } from "../browser/profile-mark";
import { useDefaultProfile, useProfiles } from "../browser/profiles";
import { useDaemon } from "../daemon";
import { Copy, Folder, FolderOpen, Plus, Terminal, Trash } from "../icons";
import { Avatar } from "../landing/pr-parts";
import { errorText, run } from "../onboarding/api";
import { HERE } from "../onboarding/parts";
import { useSettings } from "../settings/api";
import { shortPath } from "../onboarding/sources";
import { IconPicker } from "./icon-picker";
import { type Project, setProject, useProjects } from "./projects";
import { openRemoveProject } from "./remove";
import type { Followed } from "../../../shared/rows";
import { plural } from "../../../shared/words";
import { closeProject, daemonSource, type FolderCheck, type ProjectGroup, useProjectSettings } from "./store";
import { followWords, githubWords, loginOf, PROJECT_WORDS, savedWorkIn, type WorkIn, workInPick } from "../../../shared/projects";
import { SpaceMark } from "../sidebar/space-mark";
import { putProject, useSpaces } from "../sidebar/spaces";
import { BranchPicker, useRepo } from "../home/branch";
import { WorkInPicker } from "../home/pills";
import { fileManager } from "../../../shared/files";
import { DefaultModel } from "./default-model";

/*
 * A project's settings, a glass dialog over the page in front [D176 D780 D782]: its tile on top (icon, name typed in place, colour
 * dots), then its groups in a rail and the picked group's rows beside it; no Plugins (Settings › Plugins, D185), no search or Open on
 * GitHub [D259]. Each row saves as it changes [D30], Rust's record holding it (nothing written into the repo, D211), a colour
 * retinting the space at once; a refusal shows its reason under its row. Remove project is last, apart.
 */

/** Where its data comes from: the daemon. */
type SettingsSource = {
  pick(at?: string): Promise<string | null>;
  check(path: string): Promise<FolderCheck>;
  /** `projects set <id> …args`, with `change` shown meanwhile; throws Rust's reason. */
  save(project: Project, change: Partial<Project>, args: string[]): Promise<void>;
  /** `projects accounts <id>`: asks GitHub again; what it finds lands in the project's record [D631]. */
  accounts(id: string): Promise<unknown>;
  /** A folder of repositories' repositories, by path from its top [D494]. */
  repos(folder: string): Promise<string[]>;
};

const daemonSettings: SettingsSource = {
  pick: daemonSource.pick,
  check: daemonSource.check,
  save: setProject,
  accounts: (id) => run(["projects", "accounts", id]),
  repos: async (folder) => ((await run(["projects", "inspect", folder])).check?.repos ?? []) as string[],
};

/** One setting, as the dialog's rows: its name over one plain line, its control at the end, or under it when `wide`. */
function Row({ label, line, error, wide = false, children }: { label: string; line: ReactNode; error?: string | null; wide?: boolean; children: ReactNode }) {
  return (
    <li className="border-b border-divider">
      <div className={cx("flex min-h-12 gap-x-6 gap-y-2.5 px-2 py-2.5 text-sm", wide ? "flex-col" : "items-center")}>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="font-medium text-foreground">{label}</span>
          <span className="text-xs text-muted-foreground">{line}</span>
          <ErrorLine error={error} />
        </div>
        <div className={cx("flex min-w-0 items-center gap-2", wide ? "w-full" : "w-80 shrink-0 justify-end")}>{children}</div>
      </div>
    </li>
  );
}

/** A text that saves when you leave it or press Enter; Escape puts the saved one back. `onBack`: it's the saved one again. */
function SavedInput({ value, onSave, onBack, plain = false, ...props }: { value: string; onSave: (value: string) => void; onBack: () => void; placeholder?: string; "aria-label": string; className?: string; inputMode?: "numeric"; plain?: boolean }) {
  const [typed, setTyped] = useState(value);
  useEffect(() => setTyped(value), [value]);
  // `plain`: words typed over in place, a field only while hovered or typed in.
  const Field = plain ? "input" : Input;
  return (
    <Field
      {...props}
      value={typed}
      spellCheck={false}
      onChange={(event) => setTyped(event.target.value)}
      onBlur={() => (typed === value ? onBack() : onSave(typed))}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
        escape(event, typed !== value, () => {
          setTyped(value);
          onBack();
        });
      }}
    />
  );
}

/** Rust's default time limit for a project's scripts (projects.rs). */
const SETUP_MINUTES = PROJECT_WORDS.minutes.default;

/** Esc puts a changed field's saved text back; the dialog closes on the next one. */
function escape(event: KeyboardEvent, changed: boolean, back: () => void) {
  if (event.key !== "Escape" || event.nativeEvent.isComposing || !changed) return;
  event.stopPropagation();
  back();
}

/** Mounted once beside the sidebar; opened by `openProject` from anywhere. */
export function ProjectSettingsHost() {
  const { open, id, group } = useProjectSettings();
  const projects = useProjects();
  const project = projects?.find((each) => each.id === id && !each.pending);
  // Going to another page leaves it, as ⌘, and ⌘K's picks do.
  useEffect(() => {
    const leave = () => closeProject();
    addEventListener("hashchange", leave);
    return () => removeEventListener("hashchange", leave);
  }, []);
  return (
    <Dialog open={open} onOpenChange={(next) => !next && closeProject()}>
      {/* Focus waits on the card, so no ring sits on a group before the keys are used. */}
      <DialogContent data-dialog="project-settings" frame={SHEET_FRAME} initialFocus={() => document.querySelector<HTMLElement>("[data-dialog=project-settings]")}>
        <DialogTitle className={project ? "sr-only" : "shrink-0 truncate ps-6 pe-12 pt-6 pb-5 leading-tight"}>{project ? `${project.name} settings` : "Project settings"}</DialogTitle>
        {project ? (
          <ProjectSettings key={`${id}:${group}`} project={project} first={group} source={daemonSettings} />
        ) : (
          projects && <EmptyState variant="centered" icon={Folder} title="This project isn’t available" detail="Brigadier has no project by this name. Pick another in the sidebar." className="m-auto py-16" />
        )}
      </DialogContent>
    </Dialog>
  );
}

export const Login = ({ login }: { login: string }) => (
  <span className="flex min-w-0 items-center gap-2">
    <Avatar login={login} size="size-4" />
    <span className="truncate">@{login}</span>
  </span>
);

export const Profile = ({ name, hue }: { name: string; hue: number }) => (
  <span className="flex min-w-0 items-center gap-2">
    <ProfileDisc profile={{ name, hue }} size="sm" />
    <span className="truncate">{name}</span>
  </span>
);

/** A picker's first option: what the project gets with no pick of its own, and where from. */
const Follows = ({ from, children }: { from: Followed | undefined; children: ReactNode }) => (
  <span className="flex min-w-0 items-center gap-2">
    {children}
    <span className="shrink-0 text-xs text-muted-foreground">{followWords(from)}</span>
  </span>
);

/** Where a new chat here works: the new chat's own Work in menu, and its worktree pick for Existing worktree; one that's gone reads New worktree. */
function WorkInRow({ project, error, onSave }: { project: Project; error?: string | null; onSave: (pick: NonNullable<ReturnType<typeof workInPick>>) => void }) {
  const repo = useRepo(project.id, Boolean(useDaemon().daemon));
  // Existing worktree with none to work in waits here for one, never saved without it.
  const [waiting, setWaiting] = useState(false);
  const { workIn, worktree } = waiting ? { workIn: "existing" as const, worktree: null } : savedWorkIn(project, repo.info?.worktrees);
  const pick = (next: WorkIn, path?: string) => {
    const picked = workInPick(project, repo.info?.worktrees, next, path);
    setWaiting(!picked);
    if (picked) onSave(picked);
  };
  return (
    <Row label={PROJECT_WORDS.workIn.label} line={PROJECT_WORDS.workIn.line} error={error}>
      <WorkInPicker value={workIn} onChange={(next) => pick(next)} repo={project.name} />
      {workIn === "existing" && <BranchPicker workIn="existing" repo={repo} name={project.name} base={null} worktree={worktree} onBase={() => undefined} onWorktree={(path) => pick("existing", path)} />}
    </Row>
  );
}

type Group = ProjectGroup;
/** Its groups, which ⌘K lists too. */
export const GROUPS = [
  { id: "project", label: "General", line: "Where it is and the GitHub account it uses", icon: Folder, tone: "bg-group-blue" },
  { id: "setup", label: "Setup", line: "Secret files and scripts for each new worktree", icon: Terminal, tone: "bg-group-orange" },
  { id: "remove", label: "Remove", line: "Take it out of Brigadier", icon: Trash, tone: "bg-group-red" },
] as const;
/** Project's second section: how each new session here starts. */
const NEW_SESSIONS = { label: "New chats", line: "How each new chat here starts" };

const Heading = ({ label, line, className }: { label: string; line: string; className?: string }) => (
  <div className={cx("flex flex-col gap-0.5 px-2", className)}>
    <h2 className="text-sm font-medium">{label}</h2>
    <p className="text-xs text-muted-foreground">{line}</p>
  </div>
);

function ProjectSettings({ project, first, source }: { project: Project; first: Group; source: SettingsSource }) {
  // With none of its own, a project's branches start with Settings › Git's prefix.
  const inherited = useSettings().value?.branch_prefix ?? PROJECT_WORDS.branchPrefix.default;
  const [group, setGroup] = useState<Group>(first);
  const [errors, setErrors] = useState<Record<string, string | null>>({});
  const [checking, setChecking] = useState(true);
  const [repos, setRepos] = useState<string[] | null>(null);
  const [files, setFiles] = useState(project.include);
  const [setup, setSetup] = useState(project.setup);
  const [background, setBackground] = useState(project.background ?? "");
  useEffect(() => setFiles(project.include), [project.include.join("\n")]);
  useEffect(() => setSetup(project.setup), [project.setup]);
  useEffect(() => setBackground(project.background ?? ""), [project.background]);
  // Rust refuses a new folder while the project has sessions (D234 P11): don't lead there.
  const { daemon, rows: all } = useDaemon();
  const sessions = all?.filter((row) => row.project === project.id).length ?? 0;
  const folderKind = project.kind === "folder";
  // The record draws at once; GitHub is asked again behind it, for a new folder and on reconnecting too.
  useEffect(() => {
    let live = true;
    setChecking(true);
    setRepos(null);
    setErrors((now) => ({ ...now, repos: null }));
    const failed = (field: string) => (cause: unknown) => live && setErrors((now) => ({ ...now, [field]: errorText(cause) }));
    void source.accounts(project.id).then(
      () => live && setChecking(false),
      () => live && setChecking(false),
    );
    if (folderKind) void source.repos(project.folder).then((list) => live && setRepos(list), failed("repos"));
    return () => {
      live = false;
    };
  }, [project.id, project.folder, folderKind, daemon]);

  // Clicking outside both saves a field and closes the dialog: what was refused is then said in a toast.
  const refused = useRef<Record<string, string>>({});
  const here = useRef(true);
  const say = (why: string) => showToast(`Couldn't save ${project.name}'s settings: ${why}`, { tone: "error" });
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
      Object.values(refused.current).forEach(say);
    };
  }, []);
  const refuse = (field: string, why: string) => {
    if (!here.current) return say(why);
    refused.current[field] = why;
    setErrors((now) => ({ ...now, [field]: why }));
  };
  const clear = (field: string) => {
    delete refused.current[field];
    setErrors((now) => ({ ...now, [field]: null }));
  };
  /** Saves one field at once; Rust's refusal shows under its row and the record stays as it was. */
  const save = (field: string, change: Partial<Project>, args: string[]) => {
    clear(field);
    source.save(project, change, args).catch((cause) => refuse(field, errorText(cause)));
  };
  const saveFiles = (next: string[]) => {
    setFiles(next);
    const include = next.map((each) => each.trim()).filter(Boolean);
    if (include.join("\n") !== project.include.join("\n")) save("include", { include }, ["--include", include.join("\n")]);
  };
  const changeFolder = async () => {
    setErrors((now) => ({ ...now, folder: null }));
    try {
      const picked = await source.pick(project.folder);
      if (!picked) return;
      const check = await source.check(picked);
      // A new folder keeps its trust [D85], its account found again.
      if (check.kind === "repo" || check.kind === "folder") save("folder", { folder: check.kind === "repo" ? check.repo : picked, github_account: null, github: null }, ["--folder", check.kind === "repo" ? check.repo : picked]);
      else setErrors((now) => ({ ...now, folder: check.kind === "invalid" ? check.reason : `${picked} is not in a git repository` }));
    } catch (cause) {
      setErrors((now) => ({ ...now, folder: errorText(cause) }));
    }
  };
  const seen = useSpaces();
  const profiles = useProfiles();
  const fallback = useDefaultProfile();
  const github = project.github;
  const logins = github?.logins ?? [];
  const selected = loginOf(github, project.github_account ?? "");
  const followed = loginOf(github, project.follows?.github?.value ?? "");
  const followedProfile = profiles.find((each) => project.follows?.browser?.space && each.id === project.follows.browser.value) ?? fallback;
  const { sees, line: githubLine } = githubWords(github, checking);

  // Last in its group, so its GitHub facts arriving after it opens move nothing above.
  const githubRow = (github?.github ?? Boolean(selected)) && (
    <Row label={PROJECT_WORDS.github.label} line={githubLine} error={errors.github_account}>
      <Select
        label={PROJECT_WORDS.github.label}
        value={selected}
        disabled={!selected && !followed && logins.length === 0}
        align="end"
        className="w-full"
        placeholder={checking && logins.some((each) => each.sees === null) ? "Checking…" : "Choose an account"}
        onChange={(login) => save("github_account", { github_account: login || null }, ["--github-account", login])}
        options={[
          // With none found and none picked, the pill asks for one.
          ...(followed || selected ? [{ value: "", label: followed ? <Follows from={project.follows?.github}><Login login={followed} /></Follows> : "None found", hint: sees(logins.find((each) => each.login === followed)?.sees ?? null) }] : []),
          ...logins.map(({ login, sees: known }) => ({ value: login, label: <Login login={login} />, hint: sees(known) })),
          // A pick gh has since signed out of stays shown, so it can be seen and changed.
          ...(selected && !logins.some((each) => each.login === selected) ? [{ value: selected, label: <Login login={selected} />, hint: github ? "Not signed in to gh" : undefined }] : []),
        ]}
      />
    </Row>
  );

  const picked = GROUPS.find((each) => each.id === group)!;
  return (
    <>
      <div className="flex shrink-0 items-center gap-3.5 ps-6 pe-12 pt-6 pb-5">
        {/* An image shows once Rust has copied it in; an emoji at once [D30]. No colour to pick: its badge takes its name's, or one saved before. */}
        <IconPicker big hideColours id={project.id} name={project.name} icon={project.icon} colour={project.colour} onChange={(icon) => save("icon", icon.startsWith("image:") ? {} : { icon: icon || null }, ["--icon", icon])} />
        <div className="flex min-w-0 flex-1 flex-col items-start gap-2">
          <SavedInput
            plain
            aria-label="Name"
            className="-mx-1.5 w-full min-w-0 rounded-control bg-transparent px-1.5 text-lg font-semibold outline-none hover:bg-fill focus-visible:bg-fill focus-visible:focus-ring"
            value={project.name}
            onSave={(name) => (name.trim() ? save("name", { name: name.trim() }, ["--name", name.trim()]) : refuse("name", "Name can't be empty."))}
            onBack={() => clear("name")}
          />
          <ErrorLine error={errors.name ?? errors.icon} />
        </div>
      </div>
      <div className="flex min-h-0 flex-1 border-t border-divider">
        <nav aria-label="Groups" className="w-48 shrink-0 border-e border-divider p-2">
          <NavList>
            {GROUPS.map((each) => (
              <li key={each.id}>
                <NavRow aria-current={each.id === group ? "page" : undefined} onClick={() => setGroup(each.id)}>
                  <NavBadge icon={each.icon} tone={each.tone} />
                  <span className="truncate">{each.label}</span>
                </NavRow>
              </li>
            ))}
          </NavList>
        </nav>
        <div className="scroll-gutter flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-y-auto ps-6 pe-3.5 pt-4 pb-6">
          <Heading {...picked} />
          {group === "remove" ? (
            <section className="rounded-control border border-destructive-border p-1">
              <ul aria-label="Remove project">
                <li className="flex min-h-12 items-center gap-6 px-2 py-2.5 text-sm">
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="font-medium text-foreground">{PROJECT_WORDS.remove.label}</span>
                    <span className="text-xs text-muted-foreground">{PROJECT_WORDS.remove.line(folderKind)}</span>
                  </div>
                  <Button variant="soft-destructive" size="sm" onClick={() => void openRemoveProject(project.id).then(() => closeProject(project.id))}>
                    <Trash />
                    Remove project…
                  </Button>
                </li>
              </ul>
            </section>
          ) : (
            <ul aria-label={picked.label}>
              {group === "project" && (
                <>
                  <Row label="Space" line="Where the project and its chats show">
                    <Select
                      label="Space"
                      align="end"
                      className="w-full"
                      value={seen.ofProject(project)}
                      options={seen.list.map((each) => ({
                        value: each.id,
                        label: (
                          <span className="flex min-w-0 items-center gap-2">
                            <SpaceMark space={each} />
                            <span className="truncate">{each.name}</span>
                          </span>
                        ),
                      }))}
                      onChange={(to) => to !== seen.ofProject(project) && void putProject(project, to)}
                    />
                  </Row>
                  <Row label="Folder" line={sessions > 0 ? `Where it is on ${HERE}; it has ${plural(sessions, "chat", "chats")}, so it can't move` : `Where it is on ${HERE}`} error={errors.folder}>
                    <span className="min-w-0 flex-1 truncate text-end font-mono text-xs text-foreground">{shortPath(project.folder)}</span>
                    <TooltipIconButton tooltip={`Reveal in ${fileManager(window.brigadier?.platform)}`} size="icon-sm" onClick={() => void run(["projects", "reveal", project.id]).catch((cause) => showToast(`Couldn't reveal ${project.name}: ${errorText(cause)}`, { tone: "error" }))}>
                      <FolderOpen />
                    </TooltipIconButton>
                    <TooltipIconButton tooltip="Copy path" size="icon-sm" onClick={() => copyWithToast(project.folder, "path")}>
                      <Copy />
                    </TooltipIconButton>
                    <Button variant="outline" size="sm" disabled={sessions > 0} onClick={() => void changeFolder()}>
                      Change
                    </Button>
                  </Row>
                  {folderKind && (
                  <Row label="Repositories" line="The repositories in this folder; a chat works on its own copies of the ones it needs" error={errors.repos}>
                    <span className="min-w-0 truncate text-end text-xs text-muted-foreground" title={repos?.join(", ")}>
                      {repos === null ? (errors.repos ? "" : "Reading…") : repos.length === 0 ? "None yet" : `${plural(repos.length, "repository", "repositories")} · ${repos.slice(0, 3).join(", ")}${repos.length > 3 ? ` + ${repos.length - 3}` : ""}`}
                    </span>
                  </Row>
                  )}
                  {githubRow}
                </>
              )}
              {group === "setup" && (
                <>
                  <Row wide label={PROJECT_WORDS.secrets.label} line={PROJECT_WORDS.secrets.line} error={errors.include}>
                    <div className="flex w-full flex-col gap-1.5">
                      {files.map((file, index) => (
                        <div key={index} className="flex items-center gap-1">
                          <Input
                            value={file}
                            placeholder={PROJECT_WORDS.secrets.placeholder}
                            spellCheck={false}
                            aria-label={`Secret file ${index + 1}`}
                            className="font-mono"
                            onChange={(event) => setFiles(files.map((each, at) => (at === index ? event.target.value : each)))}
                            onBlur={() => saveFiles(files)}
                            onKeyDown={(event) => escape(event, files.join("\n") !== project.include.join("\n"), () => setFiles(project.include))}
                          />
                          <TooltipIconButton tooltip={`Remove ${file || "this file"}`} size="icon-md" onClick={() => saveFiles(files.filter((_, at) => at !== index))}>
                            <Trash />
                          </TooltipIconButton>
                        </div>
                      ))}
                      <Button variant="ghost" size="sm" className="self-start" onClick={() => setFiles([...files, ""])}>
                        <Plus />
                        {PROJECT_WORDS.secrets.add}
                      </Button>
                    </div>
                  </Row>
                  <Row wide label={PROJECT_WORDS.setup.label} line={`${PROJECT_WORDS.setup.line}; saved when you click away`} error={errors.setup}>
                    <div className="w-full" onBlur={() => setup !== project.setup && save("setup", { setup }, ["--setup", setup])} onKeyDown={(event) => escape(event, setup !== project.setup, () => setSetup(project.setup))}>
                      <CodeEditor value={setup} onChange={setSetup} language="bash" label={PROJECT_WORDS.setup.label} placeholder={PROJECT_WORDS.setup.placeholder} className="h-29 rounded-control bg-fill" />
                    </div>
                  </Row>
                  <Row label={PROJECT_WORDS.minutes.label} line={PROJECT_WORDS.minutes.line} error={errors.setup_minutes}>
                    <div className="w-20">
                      <SavedInput
                        aria-label="Time limit in minutes"
                        inputMode="numeric"
                        className="text-end"
                        value={String(project.setup_minutes ?? SETUP_MINUTES)}
                        onSave={(typed) => save("setup_minutes", { setup_minutes: Number(typed) }, ["--setup-minutes", typed.trim()])}
                        onBack={() => clear("setup_minutes")}
                      />
                    </div>
                    <span className="text-muted-foreground">{PROJECT_WORDS.minutes.unit}</span>
                  </Row>
                  <Row wide label={PROJECT_WORDS.background.label} line={PROJECT_WORDS.background.line} error={errors.background}>
                    <div className="w-full" onBlur={() => background !== (project.background ?? "") && save("background", { background }, ["--background", background])} onKeyDown={(event) => escape(event, background !== (project.background ?? ""), () => setBackground(project.background ?? ""))}>
                      <CodeEditor value={background} onChange={setBackground} language="bash" label={PROJECT_WORDS.background.label} placeholder={PROJECT_WORDS.background.placeholder} className="h-29 rounded-control bg-fill" />
                    </div>
                  </Row>
                </>
              )}
            </ul>
          )}
          {group === "project" && (
            <>
              <Heading {...NEW_SESSIONS} className="mt-4" />
              <ul aria-label={NEW_SESSIONS.label}>
                <Row label={PROJECT_WORDS.defaultModel.label} line={PROJECT_WORDS.defaultModel.line} error={errors.default_agent}>
                  <DefaultModel project={project} onSave={(change, args) => save("default_agent", change, args)} />
                </Row>
                {!folderKind && <WorkInRow project={project} error={errors.work_in} onSave={({ change, arg }) => save("work_in", change, ["--work-in", arg])} />}
                <Row label={PROJECT_WORDS.browserProfile.label} line={PROJECT_WORDS.browserProfile.line} error={errors.browser_profile}>
                  <Select
                    label={PROJECT_WORDS.browserProfile.label}
                    // One that's gone is no pick, as Rust resolves it [D769].
                    value={profiles.some((each) => each.id === project.browser_profile) ? project.browser_profile! : ""}
                    align="end"
                    className="w-full"
                    onChange={(id) => save("browser_profile", { browser_profile: id || null }, ["--browser-profile", id])}
                    options={[
                      { value: "", label: <Follows from={project.follows?.browser}><Profile {...followedProfile} /></Follows> },
                      ...profiles.map((each) => ({ value: each.id, label: <Profile {...each} /> })),
                    ]}
                  />
                </Row>
                <Row label={PROJECT_WORDS.trust.label} line={PROJECT_WORDS.trust.line} error={errors.trusted}>
                  <Switch aria-label={PROJECT_WORDS.trust.label} checked={project.trusted === true} onCheckedChange={(on) => save("trusted", { trusted: on }, ["--trusted", String(on)])} />
                </Row>
                <Row label={PROJECT_WORDS.branchPrefix.label} line={PROJECT_WORDS.branchPrefix.line} error={errors.branch_prefix}>
                  <SavedInput aria-label={PROJECT_WORDS.branchPrefix.label} className="font-mono" placeholder={PROJECT_WORDS.branchPrefix.none} value={project.branch_prefix ?? inherited} onSave={(prefix) => save("branch_prefix", { branch_prefix: prefix }, ["--branch-prefix", prefix])} onBack={() => clear("branch_prefix")} />
                </Row>
              </ul>
            </>
          )}
        </div>
      </div>
    </>
  );
}
