// The real card (sessions/overnight-row.tsx) on last night's report, outside Electron, in the fixture's two widths;
// under each, a stand-in composer on the real draft store, taking what the card puts back as the real one does.
import "../../src/sessions/overnight.css";
import { useState } from "react";

import { SessionOfThread } from "../../src/accounts/limit";
import { keepDraft } from "../../src/session/draft";
import { usePutBack } from "../../src/session/side";
import { OvernightRow } from "../../src/sessions/overnight-row";
import type { Item } from "../../src/thread/item";
import { swapWords } from "../../../shared/draft";
import { NIGHT, show } from "./fake";

const ok = async () => ({ ok: true });

function Composer({ id }: { id: string }) {
  const [text, setText] = useState("");
  const keep = (next: string) => (setText(next), keepDraft(ok, id, { parts: next ? [next] : [], attachmentIds: [] }));
  usePutBack(id, (message, _above, _draft, swap) => {
    const swapped = swap && swapWords([text], swap.was, swap.now);
    if (swapped) return keep(swapped.join(""));
    if (swap && !message) return;
    keep(text ? `${message}\n\n${text}` : message);
  });
  return <textarea aria-label="Composer" placeholder="Ask for follow-up changes" value={text} onChange={(event) => keep(event.target.value)} className="mt-6 h-40 w-full rounded-composer border border-divider bg-card px-4 py-3 text-sm" />;
}

show(
  "Real",
  () => {
    // Each width its own session, so the two composers don't share a draft.
    const [id] = useState(() => `night-${Math.random().toString(36).slice(2, 6)}`);
    const item = { kind: "overnight", moment: "report", id, ...NIGHT } as unknown as Extract<Item, { kind: "overnight" }>;
    return (
      <SessionOfThread.Provider value={{ id, offline: false }}>
        <OvernightRow item={item} />
        <Composer id={id} />
      </SessionOfThread.Provider>
    );
  },
  { bare: true },
);
