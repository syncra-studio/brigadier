import { type ReactNode, useState } from "react";

import { cx } from "../components/cx";
import { useDarkInk } from "./favicon";

/** A site's own icon at `className`'s size, or `fallback` where none is kept or it can't be drawn. */
export function SiteIcon({ src, className, fallback }: { src: string | null | undefined; className: string; fallback: ReactNode }) {
  const [broken, setBroken] = useState<string | null>(null);
  // Dark ink on a clear ground (GitHub's mark) sits on a light chip, or the dark ground swallows it.
  const ink = useDarkInk(src);
  if (!src || broken === src) return fallback;
  return <img src={src} alt="" aria-hidden onError={() => setBroken(src)} className={cx("shrink-0 rounded-sm", className, ink && "bg-foreground p-0.5")} />;
}
