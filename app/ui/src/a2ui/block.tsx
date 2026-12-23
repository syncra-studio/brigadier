import { createContext, type ReactNode, useContext } from "react";

import { cx } from "../components/cx";

/** Where a widget's part is drawn: on the page as the reply's own, under a title there, or in the box of one that asks something. */
export const Place = createContext<"reply" | "titled" | "box">("reply");

export function Heading({ children }: { children: ReactNode }) {
  const reply = useContext(Place) === "reply";
  const Tag = reply ? "h3" : "h4";
  return <Tag className={cx("wrap-anywhere", reply ? "text-chat-h3 font-semibold text-chat-foreground" : "text-base font-medium")}>{children}</Tag>;
}

/** A widget that shows something: its title as the reply's own heading, a muted line, then what it holds, on the page itself. */
export function Block({ title, subtitle, live, children }: { title?: string; subtitle?: string; /** Its subtitle says when it changed. */ live?: boolean; children: ReactNode }) {
  const place = useContext(Place);
  return (
    <section aria-label={title || undefined} className="@container flex w-full min-w-0 flex-col gap-4">
      {(title || subtitle) && (
        <header className="flex min-w-0 flex-col gap-0.5">
          {title && <Heading>{title}</Heading>}
          {subtitle && <p role={live ? "status" : undefined} className="text-label wrap-anywhere text-muted-foreground">{subtitle}</p>}
        </header>
      )}
      <Place value={title && place === "reply" ? "titled" : place}>{children}</Place>
    </section>
  );
}
