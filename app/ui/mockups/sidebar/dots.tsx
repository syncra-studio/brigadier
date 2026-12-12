// `&dots=a|b|c`: three ways a row's one mark could tell a question, an approval, a failure, a usage limit and a new reply
// apart, drawn over the real rows' blue dot (sidebar/row.tsx SidebarMark), found by the words it's labelled with.
// Throwaway until the owner picks one.
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { ExclamationMarkCircle, Key, QuestionMarkCircle, Warning } from "../../src/icons";

type Kind = "question" | "approval" | "failed" | "limit" | "unread";
type Look = { className: string; icon?: ReactNode };

const ICON = "size-icon-sm";
// The thread's own marks: the question card's ?, the approval card's key, an error line's !, the limit divider's warning.
const icon = (Icon: typeof Key, colour: string): Look => ({ className: `flex ${colour}`, icon: <Icon className={ICON} /> });
const dot = (className: string): Look => ({ className: `shrink-0 rounded-capsule ${className}` });
const UNREAD = dot("size-1.5 bg-link");

const LOOKS: Record<string, Record<Kind, Look>> = {
  // A: the thread's icons in their colours.
  a: { question: icon(QuestionMarkCircle, "text-link"), approval: icon(Key, "text-link"), failed: icon(ExclamationMarkCircle, "text-destructive"), limit: icon(Warning, "text-warning"), unread: UNREAD },
  // B: dots only, colour and fill: waiting on you amber, a failure red, a limit a hollow ring.
  b: { question: dot("size-2 bg-warning"), approval: dot("size-2 border-2 border-warning"), failed: dot("size-2 bg-destructive"), limit: dot("size-2 border-2 border-muted-foreground"), unread: UNREAD },
  // C: the thread's icons in the row's own ink, only a failure in red.
  c: { question: icon(QuestionMarkCircle, "text-foreground"), approval: icon(Key, "text-foreground"), failed: icon(ExclamationMarkCircle, "text-destructive"), limit: icon(Warning, "text-foreground"), unread: UNREAD },
};

function kindOf(label: string): Kind | null {
  if (label === "Needs you · question") return "question";
  if (label === "Needs you · approval") return "approval";
  if (label === "Failed") return "failed";
  if (label.startsWith("Usage limit")) return "limit";
  if (label === "New reply") return "unread";
  return null;
}

export function showDots(name: string) {
  const looks = LOOKS[name];
  if (!looks) return;
  const paint = () => {
    for (const mark of document.querySelectorAll<HTMLElement>('span[role="img"].size-1\\.5.bg-link')) {
      const look = looks[kindOf(mark.getAttribute("aria-label") ?? "") ?? "unread"];
      // React's span has no children of its own, so filling it is safe; its class changes only with its label.
      if (mark.className === look.className) continue;
      mark.className = look.className;
      if (look.icon) mark.innerHTML = renderToStaticMarkup(look.icon);
    }
  };
  new MutationObserver(paint).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
  paint();
}
