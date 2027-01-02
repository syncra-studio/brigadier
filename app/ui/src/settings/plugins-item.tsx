import { type ReactNode, useEffect, useState } from "react";

import { Button } from "../components/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../components/collapsible";
import { copyWithToast } from "../components/copy-button";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { RowAction } from "../components/row-action";
import { Skeleton } from "../components/skeleton";
import { Switch } from "../components/switch";
import { ChevronDown, ExternalLink, Globe, Plus, Spinner, ToolsSkills, Trash } from "../icons";
import { DeviceCode } from "../onboarding/agents";
import { errorText } from "../onboarding/api";
import { Markdown } from "../thread/markdown";
import type { Part } from "../../../shared/plugins";
import { type Access as At, type Device, type Entry, EVERYWHERE, type PluginActions } from "./plugins";
import { Access, Group, type Places } from "./plugins-access";
import { AddonMark } from "./plugins-marks";
import { holds, hooksOf, hostOf, isAddress, isOn, needsYou, partName, partsOf, someOn, type Thing, whenOf } from "./plugins-things";

export type ItemActs = Pick<PluginActions, "show" | "reveal"> & {
  onAdd: (at: At) => void;
  onSwitch: (on: boolean) => void;
  onPart: (part: Part, on: boolean) => void;
  /** All of it, or only these parts. */
  onRemove: (part?: Part) => void;
  onRestore: (part?: Part) => void;
  onAccess: (change: Partial<At>) => void;
  onSignIn: (part: Part) => void;
  onCancel: (part: Part) => void;
  onRetry: (part: Part) => void;
  onSignOut: (part: Part) => void;
  /** Asks for the user's own app to sign in with, where its maker takes no other. */
  onOwnApp?: () => void;
};

/** An add-on's own page: what it is and holds, and beside it who can use it, and where. */
export function ItemPage({ thing, entry, places, adding, busy, devices, acts }: { thing: Thing; /** Brigadier's own word on it, for its links. */ entry?: Entry; places: Places; adding: boolean; busy: Record<string, string>; devices: Record<string, Device>; acts: ItemActs }) {
  const [picked, setPicked] = useState(EVERYWHERE);
  const { isNew, removed } = thing;
  const live = partsOf(thing);
  const gone = removed ? [] : thing.parts.filter((part) => part.removed);
  const waits = needsYou(thing);
  // Brigadier can't sign in to it, so it has no standing here to wait on.
  const agentsOwn = live.find((part) => part.sign_in === "cli");
  const going = live.find((part) => part.item && busy[part.item]);
  const word = going && busy[going.item!];
  const device = going && devices[going.item!];
  const words = thing.kind === "skill" && live.length === 1 ? live[0] : undefined;
  const one = thing.parts.length === 1 ? live[0] : undefined;
  const line = one?.detail && { text: one.detail, name: one.kind === "skill" ? "folder path" : isAddress(one.detail) ? "address" : "command" };
  const open = (url: string) => () => window.brigadier?.openLink(url);
  const addable = !thing.found || thing.found.form;
  return (
    <div className="addon-columns">
      <div className="flex min-w-0 flex-col">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-4">
          <AddonMark thing={thing} large />
          <div className="min-w-0 flex-1 basis-60">
            <h1 title={thing.name} className="truncate text-page-title font-semibold">
              {thing.name}
            </h1>
            <p className="mt-0.5 text-sm text-muted-foreground">{holds(thing)}</p>
          </div>
          {isNew ? (
            addable && (
              <Button disabled={adding} onClick={() => acts.onAdd(picked)}>
                {adding ? <Spinner aria-hidden className="animate-spin motion-reduce:animate-none" /> : <Plus aria-hidden />}
                Add
              </Button>
            )
          ) : removed ? (
            <Button onClick={() => acts.onRestore()}>Put back</Button>
          ) : word ? (
            <>
              <span role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
                <Spinner aria-hidden className="size-icon-sm animate-spin motion-reduce:animate-none" />
                {word}
              </span>
              {word.startsWith("Waiting") && (
                <Button variant="soft" onClick={() => acts.onCancel(going)}>
                  Cancel
                </Button>
              )}
            </>
          ) : waits?.status === "needs_sign_in" && waits.sign_in === "brigadier" ? (
            <Button onClick={() => acts.onSignIn(waits)}>Sign in</Button>
          ) : waits?.status === "cant_reach" ? (
            <Button variant="soft" onClick={() => acts.onRetry(waits)}>
              Try again
            </Button>
          ) : (
            <label className="flex cursor-pointer items-center gap-3 text-sm text-muted-foreground">
              {isOn(thing) ? (someOn(thing) ?? "On") : "Off"}
              <Switch checked={isOn(thing)} onCheckedChange={acts.onSwitch} aria-label={thing.name} />
            </label>
          )}
        </div>
        {device && <div className="mt-5"><DeviceCode page={device.page} code={device.code} /></div>}
        <p className="mt-7 max-w-ch-60 text-lg text-balance break-words">{thing.about || thing.line}</p>
        {removed && <p className="mt-3 text-sm text-muted-foreground">You removed it. Put it back, and it's as it was.</p>}
        {!isNew && waits && (
          <p className={cx("mt-3 text-sm", waits.status === "cant_reach" ? "text-destructive" : "text-warning")}>
            {waits.status === "cant_reach" ? `Your agents can't reach ${hostOf(waits.detail)} right now.` : `Your agents can't use it until you sign in to ${hostOf(waits.detail)}.`}
          </p>
        )}
        {!isNew && !removed && agentsOwn && (
          <p className="mt-3 text-sm text-muted-foreground">
            {`${hostOf(agentsOwn.detail)} signs in only each agent itself. Your agent asks you the first time it uses it.`}
            {acts.onOwnApp && (
              <Button variant="link-blue" size="inline" className="ms-1.5 text-sm!" onClick={acts.onOwnApp}>
                {`Use my own ${thing.name} app`}
              </Button>
            )}
          </p>
        )}

        {((!words && live.length > 0) || gone.length > 0) && (
          <section className="mt-10">
            <h2 className="mb-3 text-lg font-semibold">What’s inside</h2>
            {live.map((part) => {
              // A lone part is the add-on itself, whose own switch and Remove are on this page already.
              const end = !isNew && !removed && thing.parts.length > 1 && <PartActions part={part} acts={acts} />;
              return part.kind === "server" ? <ServerRow key={part.key} part={part} plain={Boolean(isNew || removed)} acts={acts} end={end} /> : <SkillRow key={part.key} part={part} open={live.length === 1} acts={acts} end={end} />;
            })}
            {gone.length > 0 && (
              <p className="flex items-center gap-3 border-t border-divider pt-3.5 text-sm text-muted-foreground">
                <span className="min-w-0 flex-1 truncate">You removed {gone.map(partName).join(", ")}</span>
                <Button variant="soft" size="xs" onClick={() => gone.forEach((part) => acts.onRestore(part))}>
                  Put back
                </Button>
              </p>
            )}
          </section>
        )}
        {thing.hooks.length > 0 && (
          <section className="mt-10">
            <h2 className="mb-3 text-lg font-semibold">What it does by itself</h2>
            {hooksOf(thing).map((hook) => (
              <div key={`${hook.event} ${hook.command}`} className="flex min-h-11.5 flex-wrap items-center gap-x-3 border-t border-divider py-2 text-sm">
                <span className="font-medium">{whenOf(hook.event)}</span>
                {hook.only && <span className="text-muted-foreground">Runs in {hook.only} only</span>}
                <code title={hook.command} className="min-w-0 flex-1 basis-40 truncate font-mono text-xs text-faint-foreground">
                  {hook.command}
                </code>
              </div>
            ))}
          </section>
        )}
        {words?.view && (
          <section className="mt-10 flex flex-col gap-4 border-t border-divider pt-7 text-base">
            <h2 className="text-lg font-semibold">The words your agents follow</h2>
            <SkillWords part={words} acts={acts} />
          </section>
        )}
      </div>

      <aside className="flex min-w-0 flex-col gap-8 pt-1 text-sm">
        {!removed && addable && <Access at={isNew ? picked : thing} places={places} only={thing.only} onChange={(change) => (isNew ? setPicked((now) => ({ ...now, ...change })) : acts.onAccess(change))} />}
        <Group title={thing.maker ?? "Added by you"}>
          <div className="flex flex-col items-start gap-2.5 pt-1">
            {thing.version && <span className="text-muted-foreground">Version {thing.version}</span>}
            {entry?.website && <Out onClick={open(entry.website)}>Website</Out>}
            {entry?.privacy && <Out onClick={open(entry.privacy)}>Privacy policy</Out>}
            {line && (
              <button type="button" className="cursor-pointer rounded-xs hover:underline focus-visible:focus-ring" onClick={() => copyWithToast(line.text, line.name)}>
                Copy {line.name}
              </button>
            )}
          </div>
        </Group>
        {!isNew && !removed && (
          <Button variant="soft-destructive" className="self-start" onClick={() => acts.onRemove()}>
            <Trash aria-hidden />
            Remove
          </Button>
        )}
      </aside>
    </div>
  );
}

const Out = ({ onClick, children }: { onClick: () => void; children: ReactNode }) => (
  <button type="button" role="link" onClick={onClick} className="flex cursor-pointer items-center gap-1.5 rounded-xs hover:underline focus-visible:focus-ring">
    {children}
    <ExternalLink aria-hidden className="size-3.5 text-muted-foreground" />
  </button>
);

const STANDS: Partial<Record<NonNullable<Part["status"]>, string>> = { signed_in: "Signed in", needs_sign_in: "Not signed in yet", cant_reach: "Can't reach it" };

function ServerRow({ part, plain, acts, end }: { part: Part; /** Not had, so it has no standing. */ plain: boolean; acts: ItemActs; end: ReactNode }) {
  const stands = part.on && !plain && part.status ? STANDS[part.status] : undefined;
  return (
    <div className="group/row flex h-11.5 items-center gap-3 border-t border-divider text-sm">
      <Globe aria-hidden className={cx("size-4.5 shrink-0", part.on ? "text-group-cyan" : "text-faint-foreground")} />
      <span title={part.detail} className={cx("min-w-0 truncate font-medium", !part.on && "text-muted-foreground")}>
        {partName(part)}
      </span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground">{stands ?? (isAddress(part.detail) ? "A server" : "A server on this computer")}</span>
      {!plain && part.signed_in && part.sign_in === "brigadier" && (
        <Button variant="soft" size="xs" onClick={() => acts.onSignOut(part)}>
          Sign out
        </Button>
      )}
      {end}
    </div>
  );
}

/** Turns one part of a bundle off, or takes it out, and leaves the rest. */
function PartActions({ part, acts }: { part: Part; acts: ItemActs }) {
  const name = partName(part);
  return (
    <span className="flex shrink-0 items-center gap-3">
      <RowAction header aria-label={`Remove ${name}`} className="text-faint-foreground hover:text-destructive" onClick={() => acts.onRemove(part)}>
        <Trash />
      </RowAction>
      <Switch checked={part.on} onCheckedChange={(on) => acts.onPart(part, on)} aria-label={name} />
    </span>
  );
}

/** One skill of a pack: its line, and under it the words your agents follow. */
function SkillRow({ part, open, acts, end }: { part: Part; open: boolean; acts: ItemActs; end: ReactNode }) {
  const row = (
    <>
      <ToolsSkills aria-hidden className={cx("size-4.5 shrink-0", part.on ? "text-group-purple" : "text-faint-foreground")} />
      <span className={cx("max-w-full shrink-0 truncate font-medium", !part.on && "text-muted-foreground")}>{part.name}</span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground">{part.line}</span>
    </>
  );
  if (!part.view) return <div className="flex h-11.5 items-center gap-3 border-t border-divider text-sm">{row}</div>;
  return (
    <Collapsible defaultOpen={open} className="border-t border-divider">
      <div className="group/row flex items-center gap-3">
        <CollapsibleTrigger className="group flex h-11.5 min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-sm text-start text-sm focus-visible:focus-ring">
          {row}
          <ChevronDown aria-hidden className="size-icon-sm shrink-0 text-muted-foreground transition-transform group-data-panel-open:rotate-180" />
        </CollapsibleTrigger>
        {end}
      </div>
      <CollapsibleContent>
        <div className="flex max-w-ch-68 flex-col gap-3 ps-7.5 pt-1 pb-6 text-sm">
          <SkillWords part={part} acts={acts} />
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** A skill's own text, as its file has it, without the lines on top that only agents read. */
function SkillWords({ part, acts }: { part: Part; acts: ItemActs }) {
  const [read, setRead] = useState<{ text: string; own: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    acts.show(part.view!).then(
      (files) => {
        const file = files.find((each) => each.name === part.name) ?? files[0];
        if (live && file) setRead({ text: file.text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, ""), own: Boolean(file.own) });
        else if (live) setError("Its file isn't there any more.");
      },
      (cause: unknown) => live && setError(errorText(cause)),
    );
    return () => void (live = false);
  }, [part.view, part.name]);
  if (error) return <ErrorLine error={error} />;
  if (!read)
    return (
      <div role="status" aria-label="Opening its words" className="flex flex-col gap-2">
        <Skeleton className="h-3 w-3/4" />
        <Skeleton className="h-3 w-1/2" />
      </div>
    );
  return (
    <>
      <Markdown text={read.text} keep={`addon:${part.view}:${part.name}`} />
      {read.own && (
        <Button variant="soft" size="xs" className="self-start" onClick={() => void acts.reveal(part.key).catch((cause: unknown) => setError(errorText(cause)))}>
          Show its folder
        </Button>
      )}
    </>
  );
}
