// Settings › Plugins' library as Rust's `plugins` gives it, and the words both apps say of it: the desktop's
// (settings/plugins*.tsx) and the phone's (mobile/src/settings/Plugins.tsx) [D2043, D103].

/** Where an item is on: every project, or only these (by id). */
export type Scope = { all: true } | { projects: string[] };
export type Kind = "server" | "skill";
/** A remote server's standing; null for a skill or a local server. */
export type Status = "signed_in" | "needs_sign_in" | "cant_reach" | "off";
/** One profile of an agent that configures a server natively: its source file and host, never a secret. */
export type Connection = {
  agent: string;
  profile: string;
  source?: string | null;
  host?: string | null;
  provider: string;
  account: string;
  place: string;
  name: string;
  status: "off" | "unknown";
};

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
  connections?: Connection[] | null;
  /** A skill's folders of the user's own, which Remove leaves. */
  folders?: string[];
  set?: string | null;
  /** The agent's plugin a found server came with, whose switch covers it (`AgentPlugin.name`). */
  plugin?: string | null;
};

/** A plugin the agents have on this computer, with what is inside; one switch covers all of it. */
export type AgentPlugin = {
  /** `plugin:<name>`. */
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

/** The page's line. */
export const PLUGINS_LINE = "What your agents can use, in every chat you start.";

/** The page's filters, for ⌘K. */
export const PLUGINS_ROWS = {
  skill: { label: "Skills", description: "Skills every agent can use, in every project or only some" },
  server: { label: "MCP servers", description: "MCP servers every agent can use, in every project or only some" },
} as const;

export const STATUS: Record<Status, { label: string; variant: "success" | "warning" | "destructive" | "secondary" }> = {
  signed_in: { label: "Signed in", variant: "success" },
  needs_sign_in: { label: "Needs sign-in", variant: "warning" },
  cant_reach: { label: "Can't reach", variant: "destructive" },
  off: { label: "Off", variant: "secondary" },
};

/** What removing one does, before it goes. */
export function removeLine(item: Item): string {
  if (item.kind === "server") return "Removes it from Brigadier's library. Chats already running keep it until they end.";
  const folders = item.folders ?? [];
  return [
    item.from
      ? "New chats won't have it. Agents already running keep it until they end."
      : "New chats won't have it, and its copy is deleted.",
    folders.length > 0 && `Your own ${folders.length === 1 ? "folder stays" : "folders stay"}, so an agent may still find it there: ${folders.join(", ")}.`,
  ]
    .filter(Boolean)
    .join(" ");
}
