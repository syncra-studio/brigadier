import { type ReactNode, use, useEffect, useState } from "react";

import { useDefaultProfile, useProfiles } from "../browser/profiles";
import { Button } from "../components/button";
import { CodeEditor } from "../components/code-editor";
import { copyWithToast } from "../components/copy-button";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { Input } from "../components/input";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../components/menu";
import { Select } from "../components/select";
import { Switch } from "../components/switch";
import { showToast } from "../components/toast";
import { useOnline } from "../daemon";
import { BranchPicker, useRepo } from "../home/branch";
import { WorkInPicker } from "../home/pills";
import { Copy, DotsHorizontal, Folder, FolderOpen, Trash, Warning, X } from "../icons";
import { errorText, run } from "../onboarding/api";
import { shortPath } from "../onboarding/sources";
import { DefaultModel } from "../projects/default-model";
import { IconPicker } from "../projects/icon-picker";
import { type Project, setProject } from "../projects/projects";
import { openRemoveProject } from "../projects/remove";
import { daemonSource } from "../projects/store";
import { RowsHere } from "../session/thread";
import { useSettings } from "../settings/api";
import { SpaceMark } from "../sidebar/space-mark";
import { moveProject, useSpaces } from "../sidebar/spaces";
import { fileManager } from "../../../shared/files";
import { allowedWords, followWords, githubWords, loginOf, PROJECT_WORDS, savedWorkIn, type WorkIn, workInPick } from "../../../shared/projects";
import { plural } from "../../../shared/words";
import { CARD, Columns, Crumbs, Failed, Login, NameField, Profile, Remove, Row, Title, useFolders, useSave, useTyped } from "./parts";
import { movedTo, openSpace } from "./store";

/*
 * A project's page: its icon and name, then the scripts each new worktree is given, where they have room; beside them
 * how its new chats start, where it lives, who it works as, its secret files and what was allowed.
 */

type Save = (field: string, change: Partial<Project>, args: string[]) => void;
type Part = { project: Project; save: Save };
const { default: MINUTES, unit } = PROJECT_WORDS.minutes;

/** Where a new chat here works, and which worktree for an existing one; one that's gone reads New worktree. */
function WorkInRows({ project, save }: Part) {
  const repo = useRepo(project.id, useOnline());
  // Existing worktree with none to work in waits here for one, never saved without it.
  const [waiting, setWaiting] = useState(false);
  const { workIn, worktree } = waiting ? { workIn: "existing" as const, worktree: null } : savedWorkIn(project, repo.info?.worktrees);
  const pick = (next: WorkIn, path?: string) => {
    const picked = workInPick(project, repo.info?.worktrees, next, path);
    setWaiting(!picked);
    if (picked) save("workIn", picked.change, ["--work-in", picked.arg]);
  };
  return (
    <>
      <Row label={PROJECT_WORDS.workIn.label} field="workIn">
        <WorkInPicker value={workIn} onChange={(next) => pick(next)} repo={project.name} />
      </Row>
      {workIn === "existing" && (
        <Row label="Worktree" field="worktree">
          <BranchPicker workIn="existing" repo={repo} name={project.name} base={null} worktree={worktree} onBase={() => undefined} onWorktree={(path) => pick("existing", path)} />
        </Row>
      )}
    </>
  );
}

/** The account its pull requests and chats use, with what each can see. */
function GitHubRow({ project, save }: Part) {
  const online = useOnline();
  const [checking, setChecking] = useState(true);
  // The record draws at once; GitHub is asked again behind it, for a new folder and on reconnecting too.
  useEffect(() => {
    let live = true;
    setChecking(true);
    const done = () => live && setChecking(false);
    run(["projects", "accounts", project.id]).then(done, done);
    return () => {
      live = false;
    };
  }, [project.id, project.folder, online]);
  const { github } = project;
  const selected = loginOf(github, project.github_account ?? "");
  const theirs = project.follows?.github;
  const followed = loginOf(github, theirs?.value ?? "");
  if (!(github?.github ?? Boolean(selected))) return null;
  const logins = github?.logins ?? [];
  const { sees, line } = githubWords(github, checking);
  const pick = (login: string) => save("github", { github_account: login || null }, ["--github-account", login]);
  return (
    <Row label={PROJECT_WORDS.github.label} title={line} field="github" note={!selected && Boolean(followed) && followWords(theirs)} reset={Boolean(selected && followed) && `${followWords(theirs)}: @${followed}`} onReset={() => pick("")}>
      <Select
        label={PROJECT_WORDS.github.label}
        value={selected}
        disabled={!selected && !followed && logins.length === 0}
        className="max-w-40!"
        placeholder={checking && logins.some((each) => each.sees === null) ? "Checking…" : "Choose an account"}
        onChange={pick}
        options={[
          // With none found and none picked, the pill asks for one.
          ...(followed || selected ? [{ value: "", label: followed ? <Login login={followed} /> : "None found", hint: [followed && followWords(theirs), sees(logins.find((each) => each.login === followed)?.sees ?? null)].filter(Boolean).join(" · ") || undefined }] : []),
          ...logins.map(({ login, sees: can }) => ({ value: login, label: <Login login={login} />, hint: sees(can) })),
          // A pick gh has since signed out of stays shown, so it can be seen and changed.
          ...(selected && !logins.some((each) => each.login === selected) ? [{ value: selected, label: <Login login={selected} />, hint: github ? "Not signed in to gh" : undefined }] : []),
        ]}
      />
    </Row>
  );
}

/** The profile its chats' tabs open on; with one alone there's nothing to pick. */
function BrowserRow({ project, save }: Part) {
  const profiles = useProfiles().filter((each) => !each.deleting);
  const fallback = useDefaultProfile();
  if (profiles.length < 2) return null;
  const theirs = project.follows?.browser;
  const followed = profiles.find((each) => theirs?.space && each.id === theirs.value) ?? fallback;
  // One that's gone is no pick, as Rust resolves it [D769].
  const value = profiles.some((each) => each.id === project.browser_profile) ? project.browser_profile! : "";
  const pick = (id: string) => save("browser", { browser_profile: id || null }, ["--browser-profile", id]);
  return (
    <Row label={PROJECT_WORDS.browserProfile.label} title={PROJECT_WORDS.browserProfile.line} field="browser" note={!value && followWords(theirs)} reset={Boolean(value) && `${followWords(theirs)}: ${followed.name}`} onReset={() => pick("")}>
      <Select
        label={PROJECT_WORDS.browserProfile.label}
        value={value}
        className="max-w-40!"
        onChange={pick}
        options={[{ value: "", label: <Profile {...followed} />, hint: followWords(theirs) }, ...profiles.map((each) => ({ value: each.id, label: <Profile {...each} /> }))]}
      />
    </Row>
  );
}

/** A script, its long lines scrolled in place, in a sheet as tall as the window gives it. */
function Script({ field, title, words, value, className, onSave, children }: { field: string; title: string; words: { label: string; line: string; placeholder: string }; value: string; className: string; onSave: (text: string) => void; children?: ReactNode }) {
  const typed = useTyped(field, value, onSave);
  return (
    <>
      <Title title={`${words.line}; saved when you click away`}>{title}</Title>
      <div className={cx(CARD, "overflow-hidden", className)}>
        <div data-field={field} className="flex min-h-0 flex-1 flex-col" {...typed.field}>
          <CodeEditor label={words.label} language="bash" value={typed.text} placeholder={words.placeholder} className="flex-1" onChange={typed.setText} />
          <Failed field={field} />
        </div>
        {children}
      </div>
    </>
  );
}

/** What each new worktree is given to run, and for how long the first may. */
function Setup({ project, save }: Part) {
  const { setup_minutes } = project;
  const minutes = useTyped("minutes", String(setup_minutes ?? MINUTES), (text) => save("minutes", { setup_minutes: Number(text) }, ["--setup-minutes", text.trim()]));
  const standard = (setup_minutes ?? MINUTES) === MINUTES;
  return (
    <>
      <Script field="setup" title={PROJECT_WORDS.setup.label} words={PROJECT_WORDS.setup} value={project.setup} className="min-h-51 flex-3" onSave={(setup) => save("setup", { setup }, ["--setup", setup])}>
        <Row label={PROJECT_WORDS.minutes.label} title={PROJECT_WORDS.minutes.line} field="minutes" reset={!standard && `Back to ${MINUTES} minutes`} onReset={() => save("minutes", { setup_minutes: MINUTES }, ["--setup-minutes", String(MINUTES)])}>
          <span className="w-14" {...minutes.field}>
            <Input aria-label="Time limit in minutes" inputMode="numeric" value={minutes.text} onChange={(event) => minutes.setText(event.currentTarget.value)} />
          </span>
          <span className="pe-1.5 text-muted-foreground">{unit}</span>
        </Row>
      </Script>
      <div className="mt-5" />
      <Script field="background" title="Then, in the background" words={PROJECT_WORDS.background} value={project.background ?? ""} className="min-h-26 flex-2" onSave={(background) => save("background", { background }, ["--background", background])} />
    </>
  );
}

/** What its new branches start with: with none of its own, Settings › Git's prefix. */
function PrefixRow({ project, save }: Part) {
  const inherited = useSettings().value?.branch_prefix ?? PROJECT_WORDS.branchPrefix.default;
  const { branch_prefix: own = null } = project;
  const prefix = useTyped("prefix", own ?? inherited, (text) => save("prefix", { branch_prefix: text.trim() }, ["--branch-prefix", text.trim()]));
  return (
    <Row label={PROJECT_WORDS.branchPrefix.label} title={PROJECT_WORDS.branchPrefix.line} field="prefix" note={own === null ? "From Settings" : own === "" && PROJECT_WORDS.branchPrefix.none} reset={own !== null && `Use Settings' ${inherited || "none"}`} onReset={() => save("prefix", { branch_prefix: null }, ["--inherit-branch-prefix"])}>
      <span className="w-32" {...prefix.field}>
        <Input aria-label={PROJECT_WORDS.branchPrefix.label} placeholder={PROJECT_WORDS.branchPrefix.none} spellCheck={false} className={own === null ? "text-muted-foreground" : undefined} value={prefix.text} onChange={(event) => prefix.setText(event.currentTarget.value)} />
      </span>
    </Row>
  );
}

/** One kept entry, with its way out. */
function Kept({ text, onRemove }: { text: string; onRemove: () => void }) {
  return (
    <div className="flex h-10 items-center gap-2 ps-3.5 pe-2 font-mono text-xs">
      <span title={text} className="min-w-0 flex-1 truncate">
        {text}
      </span>
      <TooltipIconButton tooltip={`Remove ${text}`} size="icon-xs" onClick={onRemove}>
        <X />
      </TooltipIconButton>
    </div>
  );
}

/** What the user allowed here from a card, each with its way back; an entry asks again from the next step on. */
function AllowedHere({ project, save }: Part) {
  const { label, line, none } = PROJECT_WORDS.allowed;
  const all = project.allowed ?? [];
  return (
    <section data-field="allowed" className="mt-5">
      <Title title={line}>{label}</Title>
      <div className={CARD}>
        {all.length === 0 && <p className="px-3.5 py-2.5 text-xs text-muted-foreground">{none}</p>}
        {all.map((each) => (
          <Kept key={each.id} text={allowedWords(project, each)} onRemove={() => save("allowed", { allowed: all.filter((of) => of !== each) }, ["--disallow", each.id])} />
        ))}
      </div>
      <Failed field="allowed" className="pt-2" />
    </section>
  );
}

function Secrets({ project, save }: Part) {
  const { label, line, placeholder } = PROJECT_WORDS.secrets;
  const [text, setText] = useState("");
  const keep = (include: string[]) => save("secrets", { include }, ["--include", include.join("\n")]);
  const add = () => {
    const name = text.trim();
    if (name && !project.include.includes(name)) keep([...project.include, name]);
    setText("");
  };
  return (
    <section data-field="secrets" className="mt-5">
      <Title title={line}>{label}</Title>
      <div className={CARD}>
        {project.include.map((each) => (
          <Kept key={each} text={each} onRemove={() => keep(project.include.filter((of) => of !== each))} />
        ))}
        <form className="flex h-11 items-center gap-2 px-2" onSubmit={(event) => (event.preventDefault(), add())}>
          <Input aria-label="Secret file" placeholder={placeholder} spellCheck={false} value={text} onChange={(event) => setText(event.currentTarget.value)} />
          <Button type="submit" variant="soft" size="sm" disabled={!text.trim()}>
            Add
          </Button>
        </form>
      </div>
      <Failed field="secrets" className="pt-2" />
    </section>
  );
}

export function ProjectPage({ project }: { project: Project }) {
  const send = useSave();
  const save: Save = (field, change, args) => send(field, () => setProject(project, change, args));
  const { list, ofProject } = useSpaces();
  const home = ofProject(project);
  const name = useTyped("name", project.name, (text) => text.trim() && text.trim() !== project.name && save("name", { name: text.trim() }, ["--name", text.trim()]));
  const chats = (use(RowsHere) ?? []).filter((row) => row.project === project.id);
  const busy = chats.find((row) => row.mark === "working");
  const several = project.kind === "folder";
  const check = useFolders([project.folder])[project.folder];
  const missing = check?.kind === "missing";
  const repos = check?.kind === "folder" ? check.repos : check?.kind === "plain" ? [] : null;
  // Rust refuses a new folder while the project has chats (D234 P11): don't lead there.
  const settled = chats.length > 0;
  const changeFolder = async () => {
    const picked = await daemonSource.pick(project.folder);
    if (!picked) return;
    send("folder", async () => {
      const found = await daemonSource.check(picked);
      if (found.kind === "invalid") throw new Error(found.reason);
      if (found.kind !== "repo" && found.kind !== "folder") throw new Error(`${shortPath(picked)} is not in a git repository`);
      const folder = found.kind === "repo" ? found.repo : picked;
      // A new folder keeps its trust [D85], its account found again.
      await setProject(project, { folder, github_account: null, github: null }, ["--folder", folder]);
    });
  };
  const reveal = () => void run(["projects", "reveal", project.id]).catch((cause) => showToast(`Couldn't reveal ${project.name}: ${errorText(cause)}`, { tone: "error" }));
  const space = list.find((each) => each.id === home);
  return (
    <Columns label="Project settings" aside={
        <>
          <section className="pt-5 win:pt-14">
            <Title>New chats</Title>
            <div className={CARD}>
              <Row label="Model" title={PROJECT_WORDS.defaultModel.line} field="model" reset={Boolean(project.default_agent) && "Back to Automatic"} onReset={() => save("model", { default_agent: null, default_account: null, default_model: null, default_effort: null }, ["--default-agent", "null"])}>
                <DefaultModel project={project} onSave={(change, args) => save("model", change, args)} />
              </Row>
              {!several && <WorkInRows project={project} save={save} />}
              <PrefixRow project={project} save={save} />
            </div>
          </section>
          <section className="mt-5">
            <Title>Project</Title>
            <div className={CARD}>
              <Row label="Space" field="space">
                <Select
                  label="Space"
                  className="max-w-44!"
                  value={home}
                  options={list.map((each) => ({
                    value: each.id,
                    label: (
                      <span className="flex min-w-0 items-center gap-2">
                        <SpaceMark space={each} />
                        <span className="truncate">{each.name}</span>
                      </span>
                    ),
                    shown: each.name,
                  }))}
                  onChange={(to) => to !== home && (movedTo(to), send("space", () => moveProject(project.id, to)))}
                />
              </Row>
              <Row label="Folder" field="folder" note={shortPath(project.folder)} title={project.folder}>
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger render={<TooltipIconButton tooltip="Folder actions" />}>
                    <DotsHorizontal />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem disabled={missing} onClick={reveal}>
                      <FolderOpen />
                      Reveal in {fileManager(window.brigadier?.platform)}
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => copyWithToast(project.folder, "path")}>
                      <Copy />
                      Copy path
                    </DropdownMenuItem>
                    <DropdownMenuItem disabled={settled} onClick={() => void changeFolder()}>
                      <Folder />
                      Change…
                    </DropdownMenuItem>
                    {settled && <p className="px-2 pb-1.5 text-2xs text-faint-foreground">It has {plural(chats.length, "chat")}, so it can't move</p>}
                  </DropdownMenuContent>
                </DropdownMenu>
              </Row>
              {several && !missing && (
                <Row label="Repositories" field="repositories" title={repos?.join(", ")}>
                  <span title={repos?.join(", ")} className="max-w-44 truncate text-xs text-muted-foreground">
                    {repos === null ? "Reading…" : repos.length === 0 ? "None yet" : `${plural(repos.length, "repository", "repositories")} · ${repos.join(", ")}`}
                  </span>
                </Row>
              )}
              <GitHubRow project={project} save={save} />
              <BrowserRow project={project} save={save} />
              <Row label={PROJECT_WORDS.trust.label} title={PROJECT_WORDS.trust.line} field="trust" note={project.trusted !== true && "Every chat asks first"}>
                <Switch aria-label={PROJECT_WORDS.trust.label} checked={project.trusted === true} onCheckedChange={(on) => save("trust", { trusted: on }, ["--trusted", String(on)])} />
              </Row>
            </div>
          </section>
          <Secrets project={project} save={save} />
          <AllowedHere project={project} save={save} />
          <div className="mt-auto flex min-w-0 items-center gap-2 pt-3">
            <Remove disabled={Boolean(busy)} title={PROJECT_WORDS.remove.line(several)} onClick={() => void openRemoveProject(project.id)}>
              <Trash />
              Remove project…
            </Remove>
            {busy && <span className="min-w-0 truncate text-xs text-faint-foreground">“{busy.title || "New chat"}” is working</span>}
          </div>
        </>
      }
    >
      <Crumbs steps={[...(space ? [{ name: space.name, onOpen: () => openSpace(space.id) }] : []), { name: project.name }]} />
      <div className="flex items-center gap-4 pt-2 pb-6">
        {/* An image shows once Rust has copied it in; an emoji at once [D30]. No colour to pick: its badge takes its name's, or one saved before. */}
        <IconPicker big hideColours id={project.id} name={project.name} icon={project.icon} colour={project.colour} onChange={(icon) => save("icon", icon.startsWith("image:") ? {} : { icon: icon || null }, ["--icon", icon])} />
        <div className="min-w-0">
          <NameField label="Project name" text={name.text} onText={name.setText} onKeyDown={name.field.onKeyDown} onBlur={() => (name.text.trim() ? name.field.onBlur() : name.setText(project.name))} />
          <p title={project.folder} className="truncate px-2 text-label text-muted-foreground">
            {shortPath(project.folder)}
          </p>
          <Failed field="icon" className="px-2" />
        </div>
      </div>
      {missing && (
        <div role="alert" className="settings-sheet mb-5 flex min-h-11 shrink-0 items-center gap-2.5 ps-3.5 pe-2 text-label">
          <Warning className="size-icon-md shrink-0 text-warning" />
          <span className="min-w-0 flex-1 truncate">Folder not found</span>
          {!settled && (
            <Button size="sm" onClick={() => void changeFolder()}>
              Find it…
            </Button>
          )}
        </div>
      )}
      <Setup project={project} save={save} />
    </Columns>
  );
}
