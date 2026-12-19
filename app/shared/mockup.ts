// Lightweight visual mockups: 1–6 self-contained HTML pages, static images or local preview URLs kept inside a session folder
// (`sessions/<id>/mockups/<mid>/`) and pushed with the session's thread. Shared by desktop and mobile.

export type MockupKind = "html" | "image" | "url";
export type MockupViewport = "desktop" | "mobile";

export type MockupOption = {
  key: string;
  name: string;
  why?: string | null;
  kind: MockupKind;
  file: string;
  path?: string | null;
  url: string;
  shot?: string | null;
  recommended?: boolean;
  warnings?: string[];
};

export type Mockup = {
  id: string;
  session: string;
  title: string;
  viewport: MockupViewport;
  items: MockupOption[];
  at: number;
  /** The worker that built the options in the real app, and the folder of fixtures they render from. */
  worker?: string | null;
  fixtures?: string | null;
  /** The thread row of this set's card, to go back to it. */
  n?: number;
  /** The option a Build message picked, from the thread. */
  picked?: string | null;
};

/** Parses a mockup tab target (`<mid>` or `<mid>:<key>`). */
export function parseMockupTarget(target: string | null | undefined): { id: string; key: string | null } {
  const raw = (target ?? "").trim();
  if (!raw) return { id: "", key: null };
  const [id, key] = raw.split(":");
  return { id: id ?? "", key: key ? key.toUpperCase() : null };
}

/** Formats a mockup tab target for a mockup set and optional selected option key. */
export function mockupTarget(id: string, key?: string | null): string {
  return key ? `${id}:${key.toUpperCase()}` : id;
}

/** Picture URL for an option: its rendered PNG thumbnail (HTML) or image URL (still). */
export function optionPicture(option: MockupOption): string | null {
  return option.shot ?? (option.kind === "image" ? option.url : null);
}

/** Plain user message sent into chat when the user clicks Build on an option. */
export function buildOptionMessage(mockup: Mockup, option: MockupOption): string {
  const label = option.name ? `option ${option.key} (${option.name})` : `option ${option.key}`;
  const source = option.path || (mockup.fixtures ? `${mockup.fixtures} (${option.url})` : option.url);
  const ref = source ? ` Reference: ${source}` : "";
  return `Build ${label} from "${mockup.title}" into the app.${ref}`;
}

/** The attachment's id in an option's picture URL, `/attachment/<session>/<id>`; null for any other. */
export function attachmentId(url: string | null | undefined): string | null {
  const parts = (url?.split("?")[0] ?? "").split("/").filter(Boolean);
  return parts[0] === "attachment" && parts[2] ? parts[2] : null;
}

/** Option count label ("1 option", "3 options"). */
export function optionCount(n: number): string {
  return n === 1 ? "1 option" : `${n} options`;
}

/** The session's Mockups tab and its New tab card. */
export const MOCKUPS_WORDS = {
  name: "Mockups",
  all: "All",
  toPick: "To pick",
  picked: (key: string) => `Picked ${key}`,
  pickedFilter: "Picked",
  showInChat: "Show in chat",
  compare: "Compare",
  open: "Open",
  loading: "Loading mockups…",
  reconnecting: "Reconnecting…",
  empty: "No mockups yet",
  emptyDetail: "Mockups an agent draws in this chat gather here.",
  none: "Nothing here",
  error: (why: string) => `Couldn't load this chat's mockups: ${why}`,
} as const;
