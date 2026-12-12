// Mockup only: a project's settings regrouped (Project, New sessions, Setup, then Remove), drawn three ways: A a page
// beside the sidebar, B in the Settings window, C a wider dialog with a rail. Today's rows are private to
// projects/settings.tsx, so each is built here from the same real controls and words; `Row` is its copy.
import { type ComponentType, createContext, type ReactNode, useContext } from "react";

import { Button } from "../../src/components/button";
import { CodeEditor } from "../../src/components/code-editor";
import { cx } from "../../src/components/cx";
import { Dialog, DialogContent, DialogTitle } from "../../src/components/dialog";
import { TooltipIconButton } from "../../src/components/icon-button";
import { Input } from "../../src/components/input";
import { NavHeader, NavList, NavRow, NavSection } from "../../src/components/nav";
import { Select } from "../../src/components/select";
import { SettingsCard } from "../../src/components/settings-card";
import { Switch } from "../../src/components/switch";
import { ProfileDisc } from "../../src/browser/profile-mark";
import { useProfiles } from "../../src/browser/profiles";
import { WorkInPicker } from "../../src/home/pills";
import { ChatCompose, Copy, FolderOpen, type IconProps, MagnifyingGlassSearch, Plus, Terminal, Trash, Folder } from "../../src/icons";
import { HERE } from "../../src/onboarding/parts";
import { shortPath } from "../../src/onboarding/sources";
import { DefaultModel } from "../../src/projects/default-model";
import { IconPicker } from "../../src/projects/icon-picker";
import type { Project } from "../../src/projects/projects";
import { Login } from "../../src/projects/settings";
import { SettingsPage, SettingsSection } from "../../src/settings/parts";
import { SETTINGS_GROUPS, SETTINGS_PAGES } from "../../src/settings/pages";
import { ProjectBadge } from "../../src/sidebar/row";
import { githubWords, PROJECT_WORDS } from "../../../shared/projects";
import { PROJECTS, SHOP_REPOS } from "./fake";

export type Group = "project" | "sessions" | "setup" | "remove";
export const GROUPS: { id: Group; label: string; line: (folder: boolean) => string; icon: ComponentType<IconProps>; tone: string }[] = [
  { id: "project", label: "Project", line: (folder) => `Name, folder${folder ? ", repositories" : ""} and GitHub account`, icon: Folder, tone: "bg-group-blue" },
  { id: "sessions", label: "New sessions", line: () => "Model, where they work, browser and trust", icon: ChatCompose, tone: "bg-group-purple" },
  { id: "setup", label: "Setup", line: () => "Secret files and scripts for each new worktree", icon: Terminal, tone: "bg-group-orange" },
  { id: "remove", label: "Remove", line: () => "Take it out of Brigadier", icon: Trash, tone: "bg-group-red" },
];
const no = () => {};

/** Settings' nav badge (settings/shell.tsx's private SettingsBadge), copied. */
export function Mark({ icon: Icon, tone }: { icon: ComponentType<IconProps>; tone: string }) {
  return (
    <span aria-hidden className={cx("flex size-5 shrink-0 items-center justify-center rounded-sm text-chat-title", tone)}>
      <Icon className="size-3.5" />
    </span>
  );
}

/** In a narrow card every row puts its label over its control. */
export const Stacked = createContext(false);

/** projects/settings.tsx's private Row, copied; its last loses the hairline so a card's edge stands alone. */
function Row({ label, line, wide: own = false, children }: { label: string; line: ReactNode; wide?: boolean; children: ReactNode }) {
  const wide = useContext(Stacked) || own;
  return (
    <li className="border-b border-divider last:border-b-0">
      <div className={cx("flex min-h-12 gap-x-6 gap-y-2.5 px-2 py-2.5 text-sm", wide ? "flex-col" : "items-center")}>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="font-medium text-foreground">{label}</span>
          <span className="text-xs text-muted-foreground">{line}</span>
        </div>
        <div className={cx("flex min-w-0 items-center gap-2", wide ? "w-full" : "w-80 shrink-0 justify-end")}>{children}</div>
      </div>
    </li>
  );
}

/** projects/settings.tsx's private Profile label, copied. */
const Profile = ({ name, hue }: { name: string; hue: number }) => (
  <span className="flex min-w-0 items-center gap-2">
    <ProfileDisc profile={{ name, hue }} size="sm" />
    <span className="truncate">{name}</span>
  </span>
);

function ProjectRows({ project, bare }: { project: Project; bare?: boolean }) {
  const logins = project.github?.logins ?? [];
  const { sees, line } = githubWords(project.github, false);
  return (
    <>
      {!bare && (
        <Row label={PROJECT_WORDS.name.label} line="What the sidebar calls it; click its icon to change it">
          <IconPicker id={project.id} name={project.name} icon={project.icon} onChange={no} />
          <Input aria-label="Name" defaultValue={project.name} />
        </Row>
      )}
      <Row label="Folder" line={`Where it is on ${HERE}`}>
        <span className="min-w-0 flex-1 truncate text-end font-mono text-xs text-foreground">{shortPath(project.folder)}</span>
        <TooltipIconButton tooltip="Reveal in Finder" size="icon-sm">
          <FolderOpen />
        </TooltipIconButton>
        <TooltipIconButton tooltip="Copy path" size="icon-sm">
          <Copy />
        </TooltipIconButton>
        <Button variant="outline" size="sm">
          Change
        </Button>
      </Row>
      {project.kind === "folder" && (
        <Row label="Repositories" line="The repositories in this folder; a session works on its own copies of the ones it needs">
          <span className="min-w-0 truncate text-end text-xs text-muted-foreground">{`${SHOP_REPOS.length} repositories · ${SHOP_REPOS.join(", ")}`}</span>
        </Row>
      )}
      <Row label={PROJECT_WORDS.github.label} line={line}>
        <Select label={PROJECT_WORDS.github.label} value={project.github_account ?? ""} align="end" className="w-full" onChange={no} options={logins.map(({ login, sees: known }) => ({ value: login, label: <Login login={login} />, hint: sees(known) }))} />
      </Row>
    </>
  );
}

function SessionRows({ project }: { project: Project }) {
  const profiles = useProfiles();
  return (
    <>
      <Row label={PROJECT_WORDS.defaultModel.label} line={PROJECT_WORDS.defaultModel.line}>
        <DefaultModel project={project} onSave={no} />
      </Row>
      {project.kind !== "folder" && (
        <Row label={PROJECT_WORDS.workIn.label} line={PROJECT_WORDS.workIn.line}>
          <WorkInPicker value="worktree" onChange={no} repo={project.name} />
        </Row>
      )}
      <Row label={PROJECT_WORDS.browserProfile.label} line={PROJECT_WORDS.browserProfile.line}>
        <Select label={PROJECT_WORDS.browserProfile.label} value={project.browser_profile ?? "default"} align="end" className="w-full" onChange={no} options={profiles.map((each) => ({ value: each.id, label: <Profile {...each} /> }))} />
      </Row>
      <Row label={PROJECT_WORDS.trust.label} line={PROJECT_WORDS.trust.line}>
        <Switch aria-label={PROJECT_WORDS.trust.label} checked={project.trusted === true} />
      </Row>
      <Row label={PROJECT_WORDS.branchPrefix.label} line={PROJECT_WORDS.branchPrefix.line}>
        <Input aria-label={PROJECT_WORDS.branchPrefix.label} className="font-mono" defaultValue={project.branch_prefix ?? PROJECT_WORDS.branchPrefix.default} />
      </Row>
    </>
  );
}

function SetupRows({ project }: { project: Project }) {
  return (
    <>
      <Row wide label={PROJECT_WORDS.secrets.label} line={PROJECT_WORDS.secrets.line}>
        <div className="flex w-full flex-col gap-1.5">
          {project.include.map((file) => (
            <div key={file} className="flex items-center gap-1">
              <Input aria-label={file} className="font-mono" defaultValue={file} />
              <TooltipIconButton tooltip={`Remove ${file}`} size="icon-md">
                <Trash />
              </TooltipIconButton>
            </div>
          ))}
          <Button variant="ghost" size="sm" className="self-start">
            <Plus />
            {PROJECT_WORDS.secrets.add}
          </Button>
        </div>
      </Row>
      <Row wide label={PROJECT_WORDS.setup.label} line={`${PROJECT_WORDS.setup.line}; saved when you click away`}>
        <CodeEditor value={project.setup} onChange={no} language="bash" label={PROJECT_WORDS.setup.label} className="h-29 w-full rounded-control bg-fill" />
      </Row>
      <Row label={PROJECT_WORDS.minutes.label} line={PROJECT_WORDS.minutes.line}>
        <div className="w-20">
          <Input aria-label="Time limit in minutes" className="text-end" defaultValue={String(project.setup_minutes ?? PROJECT_WORDS.minutes.default)} />
        </div>
        <span className="text-muted-foreground">{PROJECT_WORDS.minutes.unit}</span>
      </Row>
      <Row wide label={PROJECT_WORDS.background.label} line={PROJECT_WORDS.background.line}>
        <CodeEditor value={project.background ?? ""} onChange={no} language="bash" label={PROJECT_WORDS.background.label} placeholder={PROJECT_WORDS.background.placeholder} className="h-29 w-full rounded-control bg-fill" />
      </Row>
    </>
  );
}

/** Today's Remove, apart and last, as projects/settings.tsx draws it. */
export const Remove = ({ project }: { project: Project }) => (
  <section className="rounded-control border border-destructive-border p-1">
    <ul aria-label="Remove project">
      <li className="flex min-h-12 items-center gap-6 px-2 py-2.5 text-sm">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="font-medium text-foreground">{PROJECT_WORDS.remove.label}</span>
          <span className="text-xs text-muted-foreground">{PROJECT_WORDS.remove.line(project.kind === "folder")}</span>
        </div>
        <Button variant="soft-destructive" size="sm">
          <Trash />
          Remove project…
        </Button>
      </li>
    </ul>
  </section>
);

const ROWS: Record<Exclude<Group, "remove">, ComponentType<{ project: Project; bare?: boolean }>> = { project: ProjectRows, sessions: SessionRows, setup: SetupRows };
/** A group's rows; `bare`, without the Name the live tile above already has. */
export function Rows({ project, group, bare }: { project: Project; group: Group; bare?: boolean }) {
  if (group === "remove") return <Remove project={project} />;
  const Of = ROWS[group];
  return (
    <ul aria-label={group}>
      <Of project={project} bare={bare} />
    </ul>
  );
}
export const groupOf = (id: Group) => GROUPS.find((each) => each.id === id)!;

/** A: the list card (the project, its four groups) and the picked group's card, as Pull Requests' page. */
export function ProjectPage({ project, group }: { project: Project; group: Group }) {
  const picked = groupOf(group);
  const folder = project.kind === "folder";
  return (
    <>
      <nav aria-label={`${project.name} settings`} className="page-card w-72.5 shrink-0 gap-2 px-2 pt-2 pb-3">
        <div className="flex h-7 shrink-0 items-center gap-2 ps-2">
          <ProjectBadge id={project.id} name={project.name} icon={project.icon} />
          <h1 className="min-w-0 flex-1 truncate text-base font-semibold">{project.name}</h1>
        </div>
        <h2 className="flex h-5.5 items-center gap-1.5 px-2 text-xs text-faint-foreground">Project settings</h2>
        <NavList>
          {GROUPS.map((each) => (
            <li key={each.id}>
              <NavRow aria-current={each.id === group ? "page" : undefined} className="gap-2.5 py-1.5">
                <Mark icon={each.icon} tone={each.tone} />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate">{each.label}</span>
                  <span className="truncate text-xs text-faint-foreground">{each.line(folder)}</span>
                </span>
              </NavRow>
            </li>
          ))}
        </NavList>
      </nav>
      <main className="page-card flex-1">
        <SettingsPage title={picked.label} description={picked.line(folder)}>
          <Rows project={project} group={group} />
        </SettingsPage>
      </main>
    </>
  );
}

/** The macOS window buttons, as devices/parts.tsx draws them: a copy, not the system's. */
export const Lights = ({ className }: { className?: string }) => (
  <span aria-hidden className={cx("flex gap-2", className)}>
    <span className="size-3 rounded-full bg-group-red" />
    <span className="size-3 rounded-full bg-group-yellow" />
    <span className="size-3 rounded-full bg-group-green" />
  </span>
);

/** B: the Settings window (960×680), its nav with a Projects section, the picked project's groups as cards. */
export function SettingsWindowDrawing({ project }: { project: Project }) {
  return (
    <div className="absolute inset-0 z-50 m-auto flex h-170 w-240 overflow-clip rounded-panel bg-background shadow-tooltip">
      <Lights className="absolute top-4 left-4 z-10" />
      <nav aria-label="Settings" className="frame-ground flex w-54 shrink-0 flex-col border-e border-divider">
        <div className="h-tab-bar shrink-0" />
        <NavHeader title="Settings" />
        <div className="ps-2 pe-2.5 pb-2">
          <label className="flex h-nav-search min-w-0 items-center gap-2 rounded-capsule border border-fill-active bg-fill px-3">
            <MagnifyingGlassSearch aria-hidden className="size-icon-md shrink-0 text-quiet-foreground" />
            <span className="text-sm text-faint-foreground">Search</span>
          </label>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto ps-2 pt-1 pb-2">
          {SETTINGS_GROUPS.flatMap((group) => [
            <NavSection key={group} title={group === "top" ? undefined : group}>
              <NavList>
                {SETTINGS_PAGES.filter((page) => page.group === group).map((page) => (
                  <li key={page.id}>
                    <NavRow>
                      <Mark icon={page.icon} tone={page.tone} />
                      <span className="truncate">{page.label}</span>
                    </NavRow>
                  </li>
                ))}
              </NavList>
            </NavSection>,
            group === "top" && (
              <NavSection key="projects" title="Projects">
                <NavList>
                  {PROJECTS.map((each) => (
                    <li key={each.id}>
                      <NavRow aria-current={each.id === project.id ? "page" : undefined}>
                        <ProjectBadge id={each.id} name={each.name} icon={each.icon} />
                        <span className="truncate">{each.name}</span>
                      </NavRow>
                    </li>
                  ))}
                </NavList>
              </NavSection>
            ),
          ])}
        </div>
      </nav>
      <div className="flex min-w-0 flex-1 flex-col pt-tab-bar">
        <main className="flex min-h-0 flex-1 overflow-x-clip">
          <SettingsPage title={project.name} description={shortPath(project.folder)} mark={<ProjectBadge id={project.id} name={project.name} icon={project.icon} size="size-9 text-base" />}>
            {GROUPS.map((each) => (
              <SettingsSection key={each.id} title={each.id === "remove" ? undefined : each.label}>
                {each.id === "remove" ? (
                  <Rows project={project} group="remove" />
                ) : (
                  <SettingsCard inset split={false}>
                    <Rows project={project} group={each.id} />
                  </SettingsCard>
                )}
              </SettingsSection>
            ))}
          </SettingsPage>
        </main>
      </div>
    </div>
  );
}

/** C: today's glass dialog, wider, a short rail of the four groups beside the picked group's rows; `head` in place of its title. */
export function ProjectDialog({ project, group, head }: { project: Project; group: Group; head?: ReactNode }) {
  const folder = project.kind === "folder";
  return (
    <Dialog open>
      {/* Focus stays on the card, so no ring sits on a group that isn't picked. */}
      <DialogContent frame="project-dialog max-w-settings gap-0 p-0" initialFocus={false}>
        <DialogTitle className={head ? "sr-only" : "shrink-0 truncate ps-6 pe-12 pt-6 pb-5 leading-tight"}>{project.name} settings</DialogTitle>
        {head && <div className="shrink-0 ps-6 pe-12 pt-6 pb-5">{head}</div>}
        <div className="flex min-h-0 flex-1 border-t border-divider">
          <nav aria-label="Groups" className="w-48 shrink-0 border-e border-divider p-2">
            <NavList>
              {GROUPS.map((each) => (
                <li key={each.id}>
                  <NavRow aria-current={each.id === group ? "page" : undefined}>
                    <Mark icon={each.icon} tone={each.tone} />
                    <span className="truncate">{each.label}</span>
                  </NavRow>
                </li>
              ))}
            </NavList>
          </nav>
          <div className="scroll-gutter flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-y-auto ps-6 pe-3.5 pt-4 pb-6">
            <div className="flex flex-col gap-0.5 px-2">
              <h2 className="text-sm font-medium">{groupOf(group).label}</h2>
              <p className="text-xs text-muted-foreground">{groupOf(group).line(folder)}</p>
            </div>
            <Rows project={project} group={group} bare={head !== undefined} />
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
