import { unmarked } from "../../../../shared/find";
import { store } from "../../onboarding/api";
import { showToast } from "../toast";

/** The reply being read aloud, by its row's id: one at a time. */
const reading = store<string | null>(null);
export const useReading = () => reading.use();

const failed = () => showToast("Couldn't read this aloud. Your computer may have no voice for it.", { tone: "error", id: "read-aloud", report: false });

export function stopReading(): void {
  reading.set(null);
  window.speechSynthesis?.cancel();
}

/** Reads a reply in the system's own voice, its code and tables' rules left out, till its end, Stop, or its chat is left. */
export function readAloud(id: string, text: string): void {
  stopReading();
  const prose = text.replace(/^([ \t]*)(`{3,}|~{3,})[\s\S]*?(?:^[ \t]*\2[ \t]*$|$(?![\s\S]))/gm, "").replace(/^[ \t]*\|?[ \t:|-]*-{3}[ \t:|-]*$/gm, "");
  // A paragraph at a time: a long text in one piece is cut short by some voices.
  const parts = unmarked(prose).replaceAll("|", ", ").split(/\n+/).filter((part) => /[\p{L}\p{N}]/u.test(part));
  if (!parts.length || !window.speechSynthesis) return void failed();
  reading.set(id);
  for (const [at, part] of parts.entries()) {
    const said = new SpeechSynthesisUtterance(part);
    if (at === parts.length - 1) said.onend = () => reading.get() === id && reading.set(null);
    said.onerror = ({ error }) => {
      // Stopped, or another reply begun: no failure.
      if (error === "canceled" || error === "interrupted" || reading.get() !== id) return;
      stopReading();
      failed();
    };
    speechSynthesis.speak(said);
  }
}
addEventListener("hashchange", () => reading.get() && stopReading());
