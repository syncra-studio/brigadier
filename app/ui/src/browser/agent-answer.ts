// What the agent hears back from a page: its words while acting, and an answer's dialogs, ask, error and address.

export type Result = Record<string, unknown> & { result: string };

export const failed = (message: string): Result => ({ result: "failed", message });

export const DOING: Record<string, string> = {
  open: "Opening a page",
  navigate: "Opening a page",
  go: "Going back or on",
  read: "Reading the page",
  click: "Clicking",
  type: "Typing",
  press: "Pressing a key",
  hover: "Pointing",
  scroll: "Scrolling",
  drag: "Dragging",
  upload: "Choosing a file",
  wait: "Waiting for the page",
  screenshot: "Looking at the page",
  eval: "Running a script",
  request: "Looking at a request",
  pdf: "Saving the page as a PDF",
  resize: "Resizing the page",
};

export function withDialogs(result: Result, answer: unknown): Result {
  const said = (answer as { dialogs?: { kind: string; message: string; yes?: boolean; answer?: string }[] } | null)?.dialogs;
  if (!Array.isArray(said) || !said.length) return result;
  const lines = said.map(({ kind, message, yes, answer: given }) => {
    const words = JSON.stringify(message);
    if (kind === "alert") return `The page showed an alert, answered OK: ${words}.`;
    if (kind === "prompt") return given === undefined ? `The page asked for text and got none: ${words}. To answer it, do it again with --answer "text".` : `The page asked for text, answered ${JSON.stringify(given)}: ${words}.`;
    return yes ? `The page asked to confirm, answered OK: ${words}.` : `The page asked to confirm, answered Cancel, so what it guards wasn't done: ${words}. To answer OK, do it again with --confirm.`;
  });
  if (result.result === "failed") return failed([result.message, ...lines].join(" "));
  return { ...result, note: [result.note, ...lines].filter(Boolean).join(" ") };
}

/** What an action may ask for, the gravest first. */
export const SENSITIVE = ["pay", "card", "credentials", "oneTimeCode", "signIn", "delete", "send", "script", "action"];

export function askOf(answer: unknown): { sensitive: string; reasons: string[]; what: string } | null {
  if (typeof answer !== "object" || !answer || !("ask" in answer)) return null;
  const ask = answer.ask as { sensitive?: unknown; reasons?: unknown[]; what?: unknown };
  const sensitive = SENSITIVE.find((each) => each === ask.sensitive);
  return sensitive ? { sensitive, reasons: SENSITIVE.filter((each) => ask.reasons?.includes(each)), what: String(ask.what ?? "") } : null;
}

export const errorOf = (answer: unknown): string | null => (typeof answer !== "object" || !answer ? "The page didn't answer." : "error" in answer ? String(answer.error) : null);

export const urlOf = (answer: unknown): string | null => (typeof answer === "object" && answer && "url" in answer ? String(answer.url) : null);
