// Lightweight visual mockups: 1–6 self-contained HTML pages, static images or local preview URLs kept inside a session folder
// (`sessions/<id>/mockups/<mid>/`) and pushed with the session's thread. Shared by desktop and mobile.

export type MockupKind = "html" | "image" | "url";
export type MockupViewport = "desktop" | "mobile";

/** Default capture / frame sizes for desktop and mobile HTML mockups. */
export const MOCKUP_VIEWPORTS: Record<MockupViewport, { width: number; height: number }> = {
  desktop: { width: 1280, height: 800 },
  mobile: { width: 393, height: 852 },
};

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
  const source = option.path || option.url;
  const ref = source ? ` Reference: ${source}` : "";
  return `Build ${label} from "${mockup.title}" into the app.${ref}`;
}

/** Option count label ("1 option", "3 options"). */
export function optionCount(n: number): string {
  return n === 1 ? "1 option" : `${n} options`;
}
