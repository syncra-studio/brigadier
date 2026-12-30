import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { Button } from "../components/button";
import { named } from "../components/composer/model-keys";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { TooltipIconButton } from "../components/icon-button";
import { Switch } from "../components/switch";
import { useOnline } from "../daemon";
import { ChevronRightAlt, Pencil, Play, Plus, Trash, X } from "../icons";
import { useProjects } from "../projects/projects";
import { daemonRun } from "../session/composer";
import { dayWords, flagValue, SCHEDULE_WORDS as W, scheduleName, projectOf, textOf, timeWords, whenWords } from "../../../shared/scheduled";
import type { Schedule } from "../../../shared/schedules";
import { LEVEL_WORDS } from "../../../shared/session/composer";
import { asGroups, type ModelGroup } from "../../../shared/session/model";
import { askDelete } from "./delete";
import { openRun, openScheduled } from "./route";
import { Badge, type Brief, Spin } from "./state";
import { runSchedule, setScheduleOn } from "./store";

const SOON = 10;
const NOW = "now";
type Line = { id: string; at: number; name: string; project: string; day: string; brief?: Brief };

/** Keeps what moves in view as it moves: each `data-slide` goes from where it was to where it is. */
function useSlides(order: string) {
  const box = useRef<HTMLDivElement>(null);
  const was = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const top = box.current!.getBoundingClientRect().top;
    const now = new Map<string, number>();
    for (const each of box.current!.querySelectorAll<HTMLElement>("[data-slide]")) {
      const at = each.getBoundingClientRect().top - top;
      const before = was.current.get(each.dataset.slide!);
      now.set(each.dataset.slide!, at);
      if (before !== undefined && before !== at && !matchMedia("(prefers-reduced-motion: reduce)").matches) each.animate([{ transform: `translateY(${before - at}px)` }, { transform: "none" }], { duration: 220, easing: "cubic-bezier(.2, .8, .2, 1)" });
    }
    was.current = now;
  }, [order]);
  return box;
}

/** What runs now and next, by day; the schedule being written has its place there already. */
export function ComingUp({ briefs, writing, lit, now, onNew, onOpen }: { briefs: Brief[]; /** The one being written or changed, and when it runs. */ writing: { each: Schedule; at: number | null } | null; lit: string | null; now: number; onNew: () => void; onOpen: (id: string) => void }) {
  const [more, setMore] = useState(false);
  const lines = briefs.flatMap((brief): Line[] => {
    const { each, name, project, news } = brief;
    if (news?.kind === "working") return [{ id: each.id, at: news.ran.at, name, project, day: NOW, brief }];
    return each.on && each.next && each.id !== writing?.each.id ? [{ id: each.id, at: each.next, name, project, day: dayWords(each.next, now), brief }] : [];
  });
  if (writing?.at && !lines.some((line) => line.id === writing.each.id)) lines.push({ id: writing.each.id, at: writing.at, name: scheduleName(writing.each), project: projectOf(writing.each), day: dayWords(writing.at, now) });
  lines.sort((a, b) => Number(b.day === NOW) - Number(a.day === NOW) || a.at - b.at);
  const kept = (line: Line) => line.id === writing?.each.id || line.id === lit;
  const soon = more ? lines : lines.filter((line, at) => at < SOON || kept(line));
  const days = [...new Set(soon.map((line) => line.day))];
  const box = useSlides(soon.map((line) => line.id + line.day).join());
  return (
    <div ref={box}>
      <div className="flex h-8 items-center justify-between">
        <h3 className="text-lg font-semibold">{W.comingUp}</h3>
        {!writing && <NewButton onNew={onNew} className="@max-settings/brief:hidden" />}
      </div>
      {days.map((day) => (
        <section key={day} className="mt-6">
          <h4 data-slide={day} className="text-label text-muted-foreground">
            {day.charAt(0).toUpperCase() + day.slice(1)}
          </h4>
          <ul className="-mx-3 mt-1.5 flex flex-col">
            {soon
              .filter((line) => line.day === day)
              .map(({ id, at, name, project, brief }) => {
                const inside = (
                  <>
                    <span className="w-11 shrink-0 text-muted-foreground tabular-nums">{timeWords(at)}</span>
                    <span className={cx("min-w-0 flex-1 truncate font-medium", name === W.new && "text-muted-foreground")}>{name}</span>
                    {day === NOW ? <Spin /> : <Badge project={project} />}
                  </>
                );
                const chat = day === NOW ? brief?.news?.ran.row?.id : undefined;
                return (
                  <li key={id} data-slide={id}>
                    {id === writing?.each.id ? (
                      <div aria-current="true" className="flex items-center gap-3 rounded-surface bg-fill px-3 py-2 text-base">
                        {inside}
                      </div>
                    ) : (
                      <button type="button" onClick={() => (chat ? openRun(chat) : onOpen(id))} className={cx("flex w-full cursor-pointer items-center gap-3 rounded-surface px-3 py-2 text-start text-base transition-colors duration-500 hover:bg-fill-faint hover:duration-0 focus-visible:focus-ring", lit === id && "bg-fill")}>
                        {inside}
                      </button>
                    )}
                  </li>
                );
              })}
          </ul>
        </section>
      ))}
      {lines.length === 0 && <p className="mt-6 text-label text-muted-foreground">{W.noNext}</p>}
      {(more ? lines.length > SOON : lines.length > soon.length) && (
        <button type="button" aria-expanded={more} onClick={() => setMore(!more)} className="mt-4 flex h-8 cursor-pointer items-center gap-1 rounded-control text-label text-faint-foreground hover:text-foreground focus-visible:focus-ring">
          {more ? "Show less" : `${lines.length - soon.length} later`}
          <ChevronRightAlt className={cx("size-icon-xs", more ? "-rotate-90" : "rotate-90")} />
        </button>
      )}
    </div>
  );
}

export const NewButton = ({ onNew, className }: { onNew: () => void; className?: string }) => (
  <Button size="sm" variant="outline" onClick={onNew} className={className}>
    <Plus />
    {W.new}
  </Button>
);

/** What a schedule's runs are made with, as rows of a list; a run's tab leaves out how often. */
export function useFacts(each: Schedule): [string, string][] {
  const project = useProjects()?.find((one) => one.id === projectOf(each))?.name;
  const level = flagValue(each.start, "--level");
  const model = flagValue(each.start, "--model");
  const online = useOnline();
  const [groups, setGroups] = useState<ModelGroup[]>([]);
  useEffect(() => {
    if (online) void daemonRun(["models", "--all"]).then((reply) => reply.ok && setGroups(asGroups(reply.groups)));
  }, [online]);
  return [
    [W.project, project ?? W.noProject],
    ["Model", model ? named(groups, flagValue(each.start, "--backend") ?? "", model) : ""],
    [W.permissions, LEVEL_WORDS.find((one) => one.level === level)?.label ?? ""],
    [W.limit, each.limit ? W.limitOf(each.limit) : W.noLimit],
    ["Runs in", each.same ? W.sameChat : W.newChat],
  ].filter((row): row is [string, string] => row[1] !== "");
}

/** One schedule in Coming up's place: what it does, how, and its switch. */
export function Details({ brief, now, onClose }: { brief: Brief; now: number; onClose: () => void }) {
  const { each, name, busy } = brief;
  const online = useOnline();
  const facts = useFacts(each);
  return (
    <section aria-label={name} onKeyDown={(event) => event.key === "Escape" && !event.defaultPrevented && onClose()}>
      <div className="flex h-8 items-center gap-1">
        <h3 title={name} className="min-w-0 flex-1 truncate text-lg font-semibold">
          {name}
        </h3>
        <TooltipIconButton tooltip={W.editItem} size="icon-md" onClick={() => openScheduled(each.id)}>
          <Pencil />
        </TooltipIconButton>
        <TooltipIconButton tooltip={W.delete} size="icon-md" onClick={() => askDelete({ schedule: each.id })}>
          <Trash />
        </TooltipIconButton>
        <TooltipIconButton autoFocus tooltip="Close" size="icon-md" onClick={onClose}>
          <X />
        </TooltipIconButton>
      </div>
      <p className="mt-3 line-clamp-10 text-base wrap-anywhere whitespace-pre-line text-foreground">{textOf(each.start)}</p>
      <dl className="mt-5 flex flex-col">
        {[[W.often, whenWords(each.when, now)], ...facts].map(([key, value]) => (
          <div key={key} className="flex justify-between gap-4 border-t border-divider py-2.5 text-label">
            <dt className="shrink-0 text-muted-foreground">{key}</dt>
            <dd className="min-w-0 text-end wrap-anywhere">{value}</dd>
          </div>
        ))}
      </dl>
      <RunAndSwitch each={each} disabled={busy || !online} />
    </section>
  );
}

export const RunAndSwitch = ({ each, disabled }: { each: Schedule; disabled: boolean }) => (
  <div className="mt-4 flex items-center gap-2.5">
    <Button variant="outline" disabled={disabled} onClick={() => runSchedule(each.id)}>
      <Play />
      {W.runNow}
    </Button>
    <span className="ms-auto text-label text-muted-foreground">{each.archived ? "Archived" : each.on ? W.on : W.paused}</span>
    {!each.archived && <Switch aria-label={W.on} checked={each.on} onCheckedChange={(on) => setScheduleOn(each.id, on)} />}
  </div>
);

/** What Rust refused, with what to do about it. */
export const Failed = ({ error, action, onAction }: { error: string; action: string; onAction: () => void }) => (
  <ErrorLine
    className="mb-4"
    size="sm"
    wrap
    error={error}
    actions={
      <Button variant="link-blue" size="inline" onClick={onAction}>
        {action}
      </Button>
    }
  />
);
