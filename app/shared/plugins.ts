// The Add-ons page's library as Rust's `plugins` gives it, and the words both apps say of it: the desktop's
// (settings/plugins*.tsx) and the phone's (mobile/src/settings/Plugins.tsx) [D2043, D103].

/** Where an item is on: every project, or only these (by id). */
export type Scope = { all: true } | { projects: string[] };
export type Kind = "server" | "skill";
/** A remote server's standing; null for a skill or a local server. */
export type Status = "signed_in" | "needs_sign_in" | "cant_reach" | "off";
/** One item of the library, as Rust's `plugins` says it [D2043]. */
export type Item = {
  key: string;
  kind: Kind;
  name: string;
  description: string;
  /** A server's address or command, a skill's folder. */
  detail: string;
  on: boolean;
  scope: Scope;
  status: Status | null;
  sign_in: "brigadier" | "cli" | null;
  /** Whether Brigadier holds its sign-in; null where it signs none in. */
  signed_in: boolean | null;
  /** The agents that get it, by label. */
  agents: string[];
  /** The catalog entry it is or came with [D572]; `with` only on a skill that came with a service. */
  catalog?: string | null;
  /** Saved icon data URL from search/install, kept when the item has no built-in catalog logo. */
  icon?: string | null;
  with?: string | null;
  /** From a project's own file (`.mcp.json`): switching it on asks first [D418]. */
  repo?: boolean;
  /** Found on this machine [D721]: where ("In Claude Code's settings"), and the skillset of its source [D720]. */
  from?: string | null;
  /** Project ids where it was found; "" means at home, independent of where it is switched on. */
  found?: string[] | null;
  /** A skill's folders of the user's own, which Remove leaves. */
  folders?: string[];
  set?: string | null;
  /** The agent's plugin a found server came with, whose switch covers it (`AgentPlugin.key`). */
  plugin?: string | null;
};

/** A plugin the agents have on this computer, with what is inside; one switch covers all of it. */
export type AgentPlugin = {
  /** `plugin:<name>@<maker>`: two makers' plugins of one name are two. */
  key: string;
  name: string;
  description: string;
  maker?: string | null;
  version?: string | null;
  on: boolean;
  scope: Scope;
  /** The agents that have it, by label: it works in those only. */
  agents: string[];
  skills: { name: string; line: string }[];
  /** What it runs by itself, and in which agent. */
  hooks: { agent: string; event: string; command: string }[];
};

/** What an add-on is for, as Rust sorts it: the desktop's wall has a panel for each. */
export type Group = "build" | "docs" | "message" | "check" | "design" | "plan" | "issues" | "watch" | "host" | "notes" | "customers" | "other";

/** One skill or server inside an add-on. */
export type Part = {
  key: string;
  kind: Kind;
  name: string;
  line: string;
  /** What it comes to: off in an add-on that's off. */
  on: boolean;
  removed: boolean;
  /** A server's address or command, a skill's folder. */
  detail: string;
  /** What `plugins show` reads it by. */
  view: string | null;
  /** The library's key for it, for its sign-in. */
  item: string | null;
  status: Status | null;
  sign_in: Item["sign_in"];
  signed_in: boolean | null;
  /** From a project's own file: switching it on asks first. */
  repo: boolean;
};

/** One thing the user added or an agent brought, once however many agents have it. */
export type Addon = {
  key: string;
  kind: "plugin" | Kind;
  name: string;
  line: string;
  about: string;
  maker: string | null;
  version: string | null;
  /** Its catalog entry: logo, website, privacy policy. */
  catalog: string | null;
  icon: string | null;
  group: Group;
  on: boolean;
  scope: Scope;
  /** The agents that may use it, by id; null for all, new ones too. */
  agents: string[] | null;
  parts: Part[];
  /** `everywhere`: for every agent it's on for, not only the one named. */
  hooks: (AgentPlugin["hooks"][number] & { everywhere: boolean })[];
  /** The only agents it can run in; null for any. */
  only: string[] | null;
  /** Taken out whole: only a search finds it, to put back. */
  removed: boolean;
};

/** The page's filters, for Settings search and ⌘K; `detail` is each one's address under it. */
export const PLUGINS_ROWS = {
  skill: { label: "Skills", description: "Skills every agent can use, in every project or only some", detail: "skill" },
  server: { label: "MCP servers", description: "MCP servers every agent can use, in every project or only some", detail: "server" },
} as const;
