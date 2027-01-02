// The Add-ons page's library as Rust's `plugins` gives it, and the words the desktop says of it
// (settings/plugins*.tsx) [D2043, D103].

/** Where an item is on: every project, or only these (by id). */
export type Scope = { all: true } | { projects: string[] };
export type Kind = "server" | "skill";
/** A remote server's standing; null for a skill or a local server. */
export type Status = "signed_in" | "needs_sign_in" | "cant_reach" | "off";
/** One skill or server of the library that's here, as a chat's menu lists it. */
export type Item = { key: string; kind: Kind; name: string; on: boolean };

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
  sign_in: "brigadier" | "cli" | null;
  /** Whether Brigadier holds its sign-in; null where it signs none in. */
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
  /** What it runs by itself, and in which agent; `everywhere`: for every agent it's on for, not only the one named. */
  hooks: { agent: string; event: string; command: string; everywhere: boolean }[];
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
