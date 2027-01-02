import type { ReactNode } from "react";

import { cx } from "../components/cx";
import { Check, Cursor } from "../icons";
import { modStyle } from "./plugins-nav";

/* What each of Brigadier's own does, as a small picture. */

/** Lit in its own colour until you have it. */
export function Scene({ id, lit, large }: { id: string; lit: boolean; large?: boolean }) {
  return (
    <div aria-hidden className={cx("relative shrink-0 overflow-hidden bg-background", large ? "mb-7 h-54 rounded-composer" : "h-32")}>
      <div className={cx("absolute inset-0", modStyle(id).tone, !lit && "opacity-26")} />
      <div className={cx("absolute inset-x-0 bottom-0 h-32 origin-bottom", large && "scale-165")}>{SCENES[id]}</div>
    </div>
  );
}

const WAVE = ["h-2", "h-3.5", "h-5.5", "h-3", "h-7.5", "h-11", "h-6.5", "h-4", "h-9", "h-13", "h-10", "h-5", "h-7", "h-11.5", "h-8.5", "h-3.5", "h-6", "h-9.5", "h-4.5", "h-2.5", "h-4", "h-2"];
const Line = ({ className }: { className: string }) => <span className={cx("block h-1 rounded-capsule bg-fill-hover", className)} />;
const Device = ({ className, children }: { className: string; children: ReactNode }) => (
  <div className={cx("absolute bottom-0 rounded-t-overlay border-3 border-b-0 border-foreground bg-background", className)}>{children}</div>
);

/** A page drawn for a desktop screen: wide, and smaller in step where the card is narrow. */
const Page = ({ className, children }: { className: string; children: ReactNode }) => (
  <span className={cx("flex aspect-3/2 min-w-0 flex-col gap-1.5 overflow-hidden bg-background", className)}>{children}</span>
);

const SCENES: Record<string, ReactNode> = {
  voice: (
    <div className="flex h-full flex-col items-center justify-center gap-2.5">
      <span className="flex h-13 items-center gap-1">{WAVE.map((height, i) => <span key={i} className={cx("w-1 rounded-capsule bg-chat-title", height)} />)}</span>
      <span className="flex h-8 items-center rounded-capsule bg-background px-3.5 text-xs whitespace-nowrap">Fix the login, then ship it<span className="ms-0.5 h-3.5 w-0.5 rounded-capsule bg-link" /></span>
    </div>
  ),
  connections: (
    <Device className="left-1/2 h-28 w-40 -translate-x-1/2 px-2.5 pt-2">
      <span className="mx-auto mb-2.5 block h-2 w-10 rounded-capsule bg-foreground" />
      <span className="block w-fit rounded-control bg-fill-hover px-2 py-1 text-2xs">Tests pass. Ship it?</span>
      <span className="ms-auto mt-1.5 block w-fit rounded-control bg-toggle-on px-2 py-1 text-2xs text-chat-title">Yes, ship it</span>
      <span className="mt-1.5 block w-fit rounded-control bg-fill-hover px-2 py-1 text-2xs">On it</span>
    </Device>
  ),
  mockups: (
    <div className="flex h-full items-center justify-center gap-2 px-2">
      <Page className="w-21 rounded-control p-1.5">
        <Line className="w-5 shrink-0" />
        <span className="min-h-0 flex-1 rounded-xs bg-group-orange" />
        <span className="flex gap-1.5"><Line className="flex-1" /><Line className="flex-1" /><Line className="flex-1" /></span>
      </Page>
      <span className="relative shrink-0">
        <Page className="w-33 rounded-control p-2.5 ring-2 ring-chat-title">
          <span className="flex items-center gap-1.5"><span className="size-1.5 rounded-capsule bg-group-pink" /><Line className="ms-auto w-3" /><Line className="w-3" /><Line className="w-3" /></span>
          <span className="flex min-h-0 flex-1 gap-2.5">
            <span className="flex flex-1 flex-col justify-center gap-1.5"><Line className="w-full bg-foreground!" /><Line className="w-8" /><span className="mt-1 h-3 w-8 rounded-capsule bg-foreground" /></span>
            <span className="w-14 rounded-xs bg-group-pink" />
          </span>
        </Page>
        <span className="absolute -end-2 -top-2 grid size-5 place-items-center rounded-capsule bg-toggle-on text-chat-title"><Check className="size-3" /></span>
      </span>
      <Page className="w-21 rounded-control p-1.5">
        <span className="flex min-h-0 flex-1 gap-1.5">
          <span className="flex w-3.5 flex-col gap-1.5"><Line className="w-full" /><Line className="w-2" /><Line className="w-3" /></span>
          <span className="grid flex-1 grid-cols-3 gap-1 *:rounded-xs *:bg-group-indigo"><i /><i /><i /><i /><i /><i /></span>
        </span>
      </Page>
    </div>
  ),
  "computer-use": (
    <>
      <div className="absolute bottom-0 left-1/2 h-25 w-38 -translate-x-1/2 rounded-t-surface bg-background p-2.5">
        <span className="mb-3 flex gap-1 *:size-1.5 *:rounded-capsule"><i className="bg-group-red" /><i className="bg-group-orange" /><i className="bg-group-green" /></span>
        <span className="flex gap-2.5"><span className="flex w-8 flex-col gap-2"><Line className="w-full" /><Line className="w-5" /><Line className="w-7" /></span><span className="grid flex-1 grid-cols-2 gap-1.5 *:h-7 *:rounded-badge *:bg-fill"><i /><i className="bg-group-blue!" /><i /><i /></span></span>
      </div>
      <Cursor className="absolute top-15 left-1/2 ms-9 size-7 fill-chat-title text-background" />
    </>
  ),
  simulators: (
    <>
      <Device className="left-1/2 h-26 w-17 -translate-x-full -ms-1.5 rounded-t-surface! p-1.5">
        <span className="mx-auto mb-2 block h-1.5 w-5 rounded-capsule bg-foreground" />
        <span className="mb-1.5 block h-8 rounded-badge bg-group-green" /><Line className="mb-1.5 w-full" /><Line className="mb-2 w-7" /><span className="block h-3.5 rounded-capsule bg-foreground" />
      </Device>
      <Device className="left-1/2 h-22 w-17 ms-1.5 rounded-t-surface! p-1.5">
        <span className="mx-auto mb-2 block size-1.5 rounded-capsule bg-foreground" />
        <span className="mb-1.5 block h-8 rounded-badge bg-group-green" /><Line className="mb-1.5 w-full" /><Line className="w-7" />
      </Device>
    </>
  ),
};
