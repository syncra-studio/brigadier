import { useEffect, useState } from "react";

import { Skeleton } from "../components/skeleton";
import { errorText } from "../onboarding/api";
import type { Kind, PluginActions } from "./plugins";
import type { AddFirst } from "./plugins-dialogs";

/** One search result, as Rust's `plugins browse` says it [D434]: `mark` the address or package its maker's mark may come from, `form` what Add is filled in with, null with `why` where Brigadier can't add it. */
export type Found = {
  key: string;
  kind: Kind;
  name: string;
  description: string;
  publisher: string;
  how: string;
  mark: string;
  /** Its own icon where its source gives one, as Rust fetched it. */
  icon?: string | null;
  /** Cache key of `icon`, persisted when installed so the row keeps its icon. */
  icon_key?: string | null;
  in_library: boolean;
  /** Its catalog entry, matched by Rust using the server's normalized address. */
  catalog?: string | null;
  form: { remote: boolean; name: string; url?: string; command?: string; values: string[] } | { source: string; skill: string } | null;
  why: string | null;
};

/** Add filled in from a result, with its mark and icon key so the icon survives installation [D418 D726]. */
export function firstOf({ form, mark, icon, icon_key }: Found & { form: object }): AddFirst {
  const saved = icon_key ?? undefined;
  if ("source" in form) return { form: { kind: "skill", from: form, icon_key: saved }, step: "install", mark: { detail: mark, icon } };
  const values = form.values.map((name, id) => ({ id, name, value: "" }));
  return {
    form: { kind: "server", remote: form.remote, name: form.name, url: form.url ?? "", command: form.command ?? "", values, icon_key: saved },
    step: values.length ? "form" : "install",
    mark: { detail: mark, icon },
  };
}

/** What the open lists have for a search, asked once the typing rests; null `asked` asks for nothing. */
export function useOpenLists(asked: string | null, browse: PluginActions["browse"]): { found: Found[]; loading: boolean; error: string | null } {
  const [state, setState] = useState<{ asked: string | null; found: Found[]; left: number; error: string | null }>({ asked: null, found: [], left: 0, error: null });
  useEffect(() => {
    if (!asked) return;
    setState({ asked, found: [], left: 2, error: null });
    let live = true;
    const timer = setTimeout(() => {
      for (const kind of ["server", "skill"] as const)
        browse(kind, asked).then(
          (found) => live && setState((now) => ({ ...now, found: [...now.found, ...found], left: now.left - 1 })),
          (cause: unknown) => live && setState((now) => ({ ...now, left: now.left - 1, error: errorText(cause) })),
        );
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [asked]);
  if (!asked) return { found: [], loading: false, error: null };
  return state.asked === asked ? { found: state.found, loading: state.left > 0, error: state.error } : { found: [], loading: true, error: null };
}

/** Grey rows while a search is out: in the grid's two columns. */
export function Loading({ rows = 6, label = "Searching" }: { rows?: number; label?: string }) {
  return (
    <div role="status" aria-label={label} className="grid grid-cols-1 gap-x-2 @reading:grid-cols-2">
        {Array.from({ length: rows }, (_, at) => (
          <div key={at} className="flex items-center gap-3 px-3 py-2.75">
            <Skeleton className="size-9 shrink-0" />
            <div className="flex flex-1 flex-col gap-1.5">
              <Skeleton className="h-3 w-24" />
              <Skeleton className={at % 3 === 1 ? "h-3 w-56" : "h-3 w-44"} />
            </div>
            <Skeleton className="h-8 w-14 rounded-full" />
          </div>
        ))}
    </div>
  );
}
