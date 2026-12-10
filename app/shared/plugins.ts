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

/** One item of the library, as Rust's `plugins` says it [D2043]. `note` is a quiet line: a skill an agent keeps its own copy of (D415), a server each agent signs in to itself (wave4 D2045). */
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
  note: string | null;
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
};

/** The page's line. */
export const PLUGINS_LINE = "What your agents can use, in every project or only some.";

/** The page's groups, for Settings search; the page and its sidebar draw these words. */
export const PLUGINS_ROWS = {
  service: { label: "Services", description: "A service's MCP server and the skills that came with it" },
  skill: { label: "Skills", description: "Skills every agent can use, in every project or only some" },
  server: { label: "MCP servers", description: "MCP servers every agent can use, in every project or only some" },
  extension: { label: "Extensions", description: "Brigadier extensions: Voice, Computer use, Simulators, Phone Connections and your own" },
} as const;

export const STATUS: Record<Status, { label: string; variant: "success" | "warning" | "destructive" | "secondary" }> = {
  signed_in: { label: "Signed in", variant: "success" },
  needs_sign_in: { label: "Needs sign-in", variant: "warning" },
  cant_reach: { label: "Can't reach", variant: "destructive" },
  off: { label: "Off", variant: "secondary" },
};

/** Where an item is on, as its tag: "Global", a project's name, "3 projects"; null when it's in none. */
export function chipOf(value: { projects: { id: string; name: string }[] }, item: Item): string | null {
  if ("all" in item.scope) return "Global";
  const names = item.scope.projects.map((id) => value.projects.find((project) => project.id === id)?.name ?? id);
  if (names.length === 0) return null;
  return names.length === 1 ? names[0]! : `${names.length} projects`;
}

/** What removing one does, before it goes. */
export function removeLine(item: Item): string {
  if (item.kind === "server") return "Removes it from Brigadier's library. Sessions already running keep it until they end.";
  const folders = item.folders ?? [];
  return [
    item.from
      ? "It leaves Brigadier's list, the / menu and brigadier skill, and Brigadier stops giving it to new sessions. Agents already running keep it until they end."
      : "It leaves Brigadier's list, the / menu and brigadier skill, its copy is deleted, and Brigadier stops giving it to new sessions.",
    folders.length > 0 && `Your own ${folders.length === 1 ? "folder stays" : "folders stay"}: ${folders.join(", ")}. An agent's own CLI may still find the skill there.`,
    "Add it again to bring it back.",
  ]
    .filter(Boolean)
    .join(" ");
}
