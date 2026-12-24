import { useEffect, useState } from "react";
import { COLUMN } from "../components/composer/composer";
import { Skeleton } from "../components/skeleton";

/** Rows on their way, in the old app's shapes [D48]: a message, then a reply's lines. */
function Placeholder() {
  return (
    <div aria-hidden className="flex flex-col gap-2">
      <Skeleton className="ml-auto h-10 w-2/5 rounded-bubble" />
      <Skeleton className="mt-4 h-4 w-4/5" />
      <Skeleton className="h-4 w-3/5" />
    </div>
  );
}

/** A thread still on its way: blank for a moment, as an open is mostly quicker, then its placeholder. */
export function Loading() {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), 200);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div role="status" className={`${COLUMN} pt-8`}>
      <span className="sr-only">Loading conversation</span>
      {late && <Placeholder />}
    </div>
  );
}

/** Under an island: the newer rows' place, asking for them whenever it's drawn, near the view. */
export function Newer({ after, newer }: { after: number; newer?: () => void }) {
  useEffect(() => newer?.(), [after, newer]);
  return (
    <div role="status" className="pt-6">
      <span className="sr-only">Loading newer messages</span>
      <Placeholder />
    </div>
  );
}
