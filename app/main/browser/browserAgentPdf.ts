// A PDF tab's text for an agent, from Chromium's own viewer: the agent's script can't see into it.
import type { WebContents } from "electron";

const PDF_VIEWER = "chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/";
const PDF_WAIT_MS = 5000;

type Op = Record<string, unknown>;
type Said = { text: string; scrolled: boolean; middle: number };

/** The viewer hands over what is selected, to its own page alone, so all of it is selected first; with how far down it the screen's middle is, 0 to 1. */
const PDF_TEXT = `new Promise((done) => {
  addEventListener("message", function heard({ data }) {
    if (data?.type !== "getSelectedTextReply") return;
    removeEventListener("message", heard);
    const { position, size, contentSize } = document.querySelector("pdf-viewer").viewport;
    done({ text: data.selectedText, scrolled: position.y > 0, middle: (position.y + size.height / 2) / (contentSize.height || Infinity) });
  });
  for (const type of ["selectAll", "getSelectedText"]) postMessage({ type }, location.origin);
})`;

/** A tab's PDF as its page's text, from the viewer in the page's frame; null for any other page. */
export async function readPdf(guest: WebContents, op: Op, onPage: (op: Op) => Promise<unknown>): Promise<unknown> {
  const viewer = guest.mainFrame.frames.find(({ url }) => url.startsWith(PDF_VIEWER));
  if (!viewer) return null;
  const asked = (viewer.executeJavaScript(PDF_TEXT) as Promise<Said>).catch(() => null);
  const said = await Promise.race([asked, new Promise<null>((resolve) => setTimeout(() => resolve(null), PDF_WAIT_MS))]);
  const lines = String(said?.text ?? "").split(/[\r\n]+/).map((line) => line.trim()).filter(Boolean);
  const text = lines.join("\n").slice(0, Number(op.max) || 20_000);
  // The text has no places of its own, so the line on screen is as far down it as the screen is down the pages.
  const at = Math.floor((said?.middle ?? 0) * lines.length);
  return { ...(await onPage(op) as object), at, scrolled: said?.scrolled ?? false, text: text || "(A PDF with no text to read here, or one still loading: a screenshot shows it.)" };
}
