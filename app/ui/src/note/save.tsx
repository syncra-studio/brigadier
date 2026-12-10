import { useContext, useRef } from "react";

import { SessionOfThread } from "../accounts/limit";
import { TooltipIconButton } from "../components/icon-button";
import { showToast } from "../components/toast";
import { useRow } from "../daemon";
import { StickyNote } from "../icons";
import { failure } from "../session/composer";
import { newId } from "../session/store";
import { openTab } from "../shell/tab-store";
import { copiedReply } from "../../../shared/markdown";
import { NOTE_WORDS } from "../../../shared/notes";
import { useNoteRun } from "./run";

/** Under an answer: a new note of the project's with the reply's text, opened in a tab, named by its first line [D913 D921]. */
export function SaveAsNote({ text }: { text: string }) {
  const session = useContext(SessionOfThread);
  const row = useRow(session?.id);
  const run = useNoteRun(session?.id ?? "");
  const saving = useRef(false);
  // A note's own chat writes its note itself, and has no tabs to open one in.
  if (!session || row?.noteChat) return null;
  const save = () => {
    if (saving.current) return;
    saving.current = true;
    const id = newId();
    void run(["write", id, "", copiedReply(text)])
      .then((reply) => (reply.ok ? openTab(session.id, "note", id) : showToast(failure(reply), { tone: "error" })))
      .finally(() => {
        saving.current = false;
      });
  };
  return (
    <TooltipIconButton tooltip={NOTE_WORDS.save} size="icon-answer" onClick={save}>
      <StickyNote />
    </TooltipIconButton>
  );
}
