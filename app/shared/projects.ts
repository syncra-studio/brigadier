import { type Agent, accountChoices, INHERIT_ACCOUNT, type SwitchAgent } from "./accounts";
// A project's settings, the words both apps say of them: the desktop's (projects/settings.tsx) and the phone's
// (mobile/src/settings/Projects.tsx) [D103].
import type { Project } from "./rows";

export const PROJECT_WORDS = {
  name: { label: "Name", line: "What the sidebar calls it" },
  trust: { label: "Trust this folder", line: "Agents work here, asking only as your permission level says; off, every session here asks first" },
  branchPrefix: { label: "Branch prefix", line: "Starts each new session's branch name; leave it empty for none", none: "No prefix", default: "brigadier/" },
  github: { label: "GitHub account" },
  defaultModel: { label: "Default model", line: "New chats in this project start on it; Automatic is its last model" },
  workIn: { label: "Work in", line: "Where new chats here start; picking another on a new chat changes it" },
  browserProfile: { label: "Browser profile", line: "Its sessions' browser tabs open signed in as this profile; a tab can still switch" },
  secrets: { label: "Secret files", line: "Git-ignored files, such as .env.local, copied into every new session's worktree and never shown", placeholder: ".env.local", add: "Add file" },
  setup: { label: "Setup script", line: "Runs in each new worktree before its first turn, only while the folder is trusted", placeholder: "pnpm install" },
  minutes: { label: "Time limit", line: "How long the setup script may run; past it the script is stopped, and the agent starts", unit: "minutes", default: 15 },
  background: {
    label: "Runs in the background",
    line: "Starts once the setup script ends and runs beside the agent, which may start before it ends: only work whose output the agent doesn't read or edit at once, like a dev server, a long build or a database seed. It runs until it ends or the session is archived",
    placeholder: "cargo build",
  },
  remove: { label: "Remove project", line: (folder: boolean) => `Takes it and its sessions out of Brigadier; the folder${folder ? " and its repositories stay" : " stays"}, with branches that hold unmerged work asked about first` },
} as const;

/** What a project's GitHub account is for, and whether a login can see it: as Rust last read its repositories. */
export function githubWords(github: Project["github"], checking: boolean) {
  // A folder's several repositories are seen together; one is in a single repository's words.
  const several = github?.of && github.of.length > 1 ? `all ${github.of.length} repositories` : null;
  const on = github?.host ? ` on ${github.host}` : "";
  const sees = (known: boolean | null) => (known === null ? (checking ? "Checking…" : undefined) : `${known ? "Can" : "Can't"} see ${several ? several + on : "this repository"}`);
  const used = `${several ? `Pull requests and sessions in ${several}` : "Its pull requests and sessions"}${on} use it`;
  return { sees, line: github?.ssh ? `${used}; pushes over SSH use your SSH key` : used };
}

// Clone, as both apps' Add project takes a repository.
/** `owner/name` is a GitHub repository (never `.` or `..` segments); anything else is taken as typed. */
export const SHORTHAND = /^(?!\.{1,2}\/)[\w.-]+\/(?!\.{1,2}(?:\.git)?$)[\w.-]+$/;
export const cloneUrl = (typed: string) => {
  const url = typed.trim();
  return SHORTHAND.test(url) ? `https://github.com/${url.replace(/\.git$/, "")}.git` : url;
};
/** The folder a clone of `url` goes in: its last path part, without query/fragment or `.git`. */
export const folderFromUrl = (url: string) =>
  (url.trim().replace(/[?#].*$/, "").replace(/\/+$/, "").split(/[/:]/).pop() ?? "").replace(/\.git$/, "");

/** Adding a project with no form: the page after the last space, the Library's and ⌘K's "Not added yet", the new space's asks. */
export const ADD_WORDS = {
  field: "Add a project",
  here: "Beside your projects",
  github: "GitHub",
  places: "Where from",
  mac: "This Mac",
  fresh: "New",
  back: "Back",
  chooseLine: "Any folder on this Mac",
  name: "Name the new project",
  freshLine: "A new empty folder with git started, ready for its first session.",
  inside: (folder: string) => `In ${folder}`,
  change: "Change…",
  create: "Create project",
  accounts: "Accounts",
  all: "All",
  hidden: "Not in the sidebar",
  notAdded: "Not added yet",
  choose: "Choose a folder…",
  startNamed: (name: string) => `Start “${name}” empty`,
  nothing: "Nothing by that name",
  nothingLine: "Look in the other place, or start it new.",
  clone: (name: string) => `Clone ${name}`,
  cloning: (repo: string) => `Cloning ${repo}…`,
  adding: "Adding…",
  starting: "Starting git…",
  noGh: "Install gh to browse repos, or paste any git URL.",
  signedOut: "Sign in to gh to browse repos, or paste any git URL.",
  colour: "Colour",
  rename: "Rename or set an icon",
  done: "Done",
  open: "Add and open",
  stay: "Add and keep browsing",
  add: "Add",
  livesIn: "Lives in",
  fromGitHub: "Comes from GitHub",
  clonedInto: (repo: string, dest: string) => `${repo}, cloned into ${dest}`,
  retry: "Retry",
  remove: "Remove",
  offline: "Waiting for Brigadier to reconnect…",
} as const;

/** Why a new repository's name can't be its folder's, or null. */
export const folderProblem = (folder: string) =>
  !folder || folder === "." || folder === ".." || folder.includes("/") || folder.includes("\\")
    ? folder
      ? `"${folder}" can't be a folder name.`
      : "Name the repository."
    : null;

/** A project's icon picks, `tag:<n>` the nth colour's and `emoji:<it>`, as the desktop's picker (projects/icon-picker.tsx) lays them out. */
export const PROJECT_ICONS = {
  colours: ["Coral", "Mint", "Sunflower", "Violet", "Sky", "Tangerine", "Lime", "Pink", "Periwinkle", "Rose"],
  emoji: [
    "🚀", "⭐", "🔥", "💡", "🎯", "🧪", "🛠️", "⚙️",
    "📦", "📚", "📝", "📈", "💬", "🔒", "🌍", "🏠",
    "🐛", "🧩", "🧭", "🎨", "🎵", "🌱", "🍀", "☕",
    "🦊", "🐙", "🐳", "🦄", "🍎", "⚡", "❤️", "🙂",
  ],
} as const;

/** The ten project colours in hue order (each maps to `--color-tile-<name>` in theme.css). */
export const PROJECT_SPECTRUM = [
  PROJECT_ICONS.colours[0],
  PROJECT_ICONS.colours[5],
  PROJECT_ICONS.colours[2],
  PROJECT_ICONS.colours[6],
  PROJECT_ICONS.colours[1],
  PROJECT_ICONS.colours[4],
  PROJECT_ICONS.colours[8],
  PROJECT_ICONS.colours[3],
  PROJECT_ICONS.colours[7],
  PROJECT_ICONS.colours[9],
] as const;

/** One project default, shared by the desktop and phone settings. */
type DefaultChoice = { provider: string; account: string | null; value: string; label: string; disabled: boolean; hint?: string };
export function projectAgentChoices(accounts: SwitchAgent[], agents: Agent[] | null | undefined): DefaultChoice[] {
  return accounts.flatMap<DefaultChoice>((agent) => {
    const info = agents?.find((each) => each.name === agent.name);
    const hint = !agent.installed ? "Not installed" : info?.enabled === false ? "Disabled in Providers" : undefined;
    if (!agent.accounts) {
      const unavailable = hint ?? (info?.signed_in === false && !info.models?.length ? "Sign in first" : undefined);
      return [{ provider: agent.name, account: null, value: JSON.stringify([agent.name, null]), label: agent.label, disabled: Boolean(unavailable), hint: unavailable }];
    }
    return accountChoices(agent).map((choice) => ({
      provider: agent.name,
      account: choice.value,
      value: JSON.stringify([agent.name, choice.value]),
      label: `${agent.label} · ${choice.label}`,
      disabled: Boolean(hint) || choice.disabled,
      hint: hint ?? choice.hint,
    }));
  });
}

export const projectDefaultValue = (project: Pick<Project, "default_agent" | "default_account">) =>
  project.default_agent ? JSON.stringify([project.default_agent, project.default_account ?? null]) : INHERIT_ACCOUNT;

export const AUTOMATIC_AGENT = { value: INHERIT_ACCOUNT, label: "Automatic", hint: "Use the project's last model when available" };

/** Where a new session works: its own worktree (the default), the project's own folder, or another worktree of it [D160, D388]. */
export type WorkIn = "worktree" | "local" | "existing";
export const WORK_IN_WORDS: Record<WorkIn, string> = { worktree: "New worktree", local: "Local checkout", existing: "Existing worktree" };

type Listed = readonly { path: string }[] | undefined;
type Saved = Pick<Project, "work_in" | "work_in_worktree"> | null | undefined;
// A worktree the project still lists; until its list is read, the saved one stands.
const listed = (path: string | null | undefined, worktrees: Listed) => (path && (!worktrees || worktrees.some((each) => each.path === path)) ? path : null);

/** A project's saved Work in, preselected for a new chat there: Existing worktree in the one it remembers, or New worktree once that's gone. */
export function savedWorkIn(project: Saved, worktrees?: Listed): { workIn: WorkIn; worktree: string | null } {
  if (project?.work_in !== "existing") return { workIn: project?.work_in ?? "worktree", worktree: null };
  const worktree = listed(project.work_in_worktree, worktrees);
  return worktree ? { workIn: "existing", worktree } : { workIn: "worktree", worktree: null };
}

/**
 * A Work in pick to save (`projects set --work-in`), with the change it shows at once. Existing worktree goes with `path`,
 * else the one remembered while it's listed; with neither it's null: the pick waits for a worktree, never saved without one.
 */
export function workInPick(project: Saved, worktrees: Listed, workIn: WorkIn, path?: string): { change: Partial<Project>; arg: string; worktree: string | null } | null {
  const worktree = workIn === "existing" ? (path ?? listed(project?.work_in_worktree, worktrees)) : null;
  if (workIn === "existing" && !worktree) return null;
  // The worktree picked stays saved through another place, for when Existing worktree comes back.
  return { change: { work_in: workIn === "worktree" ? null : workIn, ...(worktree && { work_in_worktree: worktree }) }, arg: worktree ? `existing:${worktree}` : workIn, worktree };
}
