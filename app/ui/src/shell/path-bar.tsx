import { createContext, type ReactNode, use } from "react";
import { createPortal } from "react-dom";

import { cx } from "../components/cx";

/** The end of the breadcrumb row over one of the app's own pages (app-page.tsx), null before it's drawn; undefined off one. */
export const PageEnd = createContext<HTMLElement | null | undefined>(undefined);
/** `children` at the end of that row. */
export function AtPageEnd({ children }: { children: ReactNode }) {
  const end = use(PageEnd);
  return end ? createPortal(children, end) : null;
}

/** The row over a tab's page: what's given centred on the page, `start` and `end` at its sides. On a page of the app's own the breadcrumb row is it. */
export function PathBar({ start, end, slot, className, children }: { start?: ReactNode; end?: ReactNode; slot: string; className?: string; children: ReactNode }) {
  if (use(PageEnd) !== undefined) return <AtPageEnd>{end}</AtPageEnd>;
  return (
    <div data-slot={slot} className={cx("flex h-panel-header shrink-0 items-center gap-1.5 px-2", className)}>
      {/* Both sides start from nothing and share what's left, so the middle is the page's until a side needs its room. */}
      <div className="flex flex-1 items-center gap-1.5">{start}</div>
      {children}
      <div className="flex flex-1 items-center justify-end gap-1.5">{end}</div>
    </div>
  );
}

/** Where the page is, as Notes / its title: the first part in front, a part with `onClick` a button. */
export function Path({ parts }: { parts: readonly { label: string; onClick?: () => void }[] }) {
  return (
    <nav aria-label="Path" className="flex min-w-0 items-center gap-1.5 text-label select-none">
      {parts.map(({ label, onClick }, at) => {
        const look = cx("truncate rounded-control px-1", at === 0 ? "max-w-48 shrink-0 font-medium text-foreground" : "min-w-0 text-muted-foreground");
        return (
          <span key={at} className={cx("flex items-center gap-1.5", at === 0 ? "shrink-0" : "min-w-0")}>
            {at > 0 && <span aria-hidden className="text-faint-foreground">/</span>}
            {onClick ? (
              <button type="button" onClick={onClick} className={cx(look, "hover:bg-fill focus-visible:focus-ring")}>
                {label}
              </button>
            ) : (
              <span className={look}>{label}</span>
            )}
          </span>
        );
      })}
    </nav>
  );
}
