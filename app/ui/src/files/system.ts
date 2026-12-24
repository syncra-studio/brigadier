import { useEffect, useState } from "react";

/** An app that opens a file, its icon as a `data:` URL. */
export type Opener = { name: string; icon: string | null };

/** A file by its place on this computer, and what tells one writing of it from the next. */
type Placed = { at: string; stamp: string };

const ask = <T,>(what: string, at: string, app?: string) => (window.brigadier?.file(what, at, app) ?? Promise.resolve(null)).catch(() => null) as Promise<T | null>;

/** What the system does with a file, by its place on this computer (app/main/files.ts); null once it's gone. */
export const system = {
  apps: (at: string) => ask<Opener[]>("apps", at),
  /** With its default app, or the one named: whether it opened. */
  open: (at: string, app?: string) => ask<boolean>("open", at, app),
  reveal: (at: string) => ask<boolean>("reveal", at),
  /** A copy of it where the user picks: false if it couldn't be made. */
  save: (at: string) => ask<boolean>("save", at),
  /** Quick Look's own window, on a Mac. */
  look: (at: string) => ask<boolean>("look", at),
  /** The address of an HTML file as a page. */
  page: (at: string) => ask<string>("page", at),
};

/** What the system says about a file, asked again once it's written again: undefined while it's asked. */
export function useSystem<T>(what: "address" | "picture" | "apps", file: Placed): T | null | undefined {
  const key = `${what}\0${file.at}\0${file.stamp}`;
  const [got, setGot] = useState<{ key: string; value: T | null } | null>(null);
  useEffect(() => {
    let live = true;
    void ask<T>(what, file.at).then((value) => live && setGot({ key, value }));
    return () => void (live = false);
  }, [key]);
  return got?.key === key ? got.value : undefined;
}

/** A file's own address for a sound, video, PDF or picture, new once it's written again. */
export function useAddress(file: Placed): string | null | undefined {
  const address = useSystem<string>("address", file);
  return address && `${address}?${encodeURIComponent(file.stamp)}`;
}
