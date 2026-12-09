import type { ReactNode } from "react";

/** Reflows to one column inside narrow panes. */
export function Grid({ children }: { children: ReactNode }) {
  return <div className="@container w-full"><div className="grid min-w-0 grid-cols-1 gap-3 @card-narrow:grid-cols-2">{children}</div></div>;
}
