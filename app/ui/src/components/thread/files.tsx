import { useContext, useEffect, useState } from "react";

import { SessionOfThread } from "../../accounts/limit";
import { ask, useSteadyRow } from "../../daemon";
import { FileIcon, Folder, FolderOpen } from "../../icons";
import { daemonRun } from "../../session/composer";
import { baseName, fileManager, madeWords, sizeWords } from "../../../../shared/files";
import type { Turn } from "../../../../shared/thread";
import { Button } from "../button";
import { cx } from "../cx";
import { TooltipIconButton } from "../icon-button";
import { showToast } from "../toast";

/** Which of `made` were deleted since, looked at again as a turn ends or the window comes back; never one whose whole checkout went. */
function useDeleted(owner: string | undefined, made: readonly { path: string; root: string }[]) {
  const [deleted, setDeleted] = useState<ReadonlySet<string>>(new Set());
  const running = useSteadyRow(owner)?.running === true;
  const all = [...new Set(made.flatMap(({ path, root }) => [path, root]))].join("\0");
  useEffect(() => {
    if (!owner) return;
    let on = true;
    const look = () =>
      ask({ op: "paths", owner, paths: all.split("\0") }, (reply) => {
        if (on && reply.ok) setDeleted(new Set(made.filter(({ path, root }) => reply.found[root] && !reply.found[path]).map(({ path }) => path)));
      });
    look();
    window.addEventListener("focus", look);
    return () => {
      on = false;
      window.removeEventListener("focus", look);
    };
    // `all` is what `made` says.
  }, [owner, all, running]);
  return deleted;
}

/** The files a turn made that aren't code changes, first in its reply: a chip each, then a line for a folder of many. */
export function Files({ files, folders }: NonNullable<Turn["made"]>) {
  const owner = useContext(SessionOfThread)?.id;
  const deleted = useDeleted(owner, [...files, ...folders]);
  const show = `Show in ${fileManager(window.brigadier?.platform)}`;
  const reveal = (path: string) =>
    owner && void daemonRun(["attach", owner, "reveal", path]).then((reply) => !reply.ok && showToast(String(reply.error ?? `Couldn't show ${baseName(path)}`), { tone: "error" }));
  return (
    <section aria-label="Files" className="flex min-w-0 flex-col gap-2">
      {files.length > 0 && (
        <ul className="flex min-w-0 flex-wrap gap-2">
          {files.map(({ path, bytes }) => {
            const [name, gone] = [baseName(path), deleted.has(path)];
            return (
              <li key={path} title={path} className={cx("flex h-9 max-w-full min-w-0 items-center gap-2 rounded-surface border border-border ps-2.5", gone ? "pe-3" : "bg-fill-subtle pe-1.5")}>
                <FileIcon name={name} className={gone ? "opacity-disabled" : undefined} />
                <span className={cx("min-w-0 truncate text-sm", gone && "text-faint-foreground line-through")}>{name}</span>
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{gone ? "Deleted" : sizeWords(bytes)}</span>
                {!gone && (
                  <TooltipIconButton tooltip={show} aria-label={show.replace("Show", `Show ${name}`)} className="text-muted-foreground" onClick={() => reveal(path)}>
                    <FolderOpen />
                  </TooltipIconButton>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {folders.map((folder) => (
        <p key={`${folder.path} ${folder.kind}`} title={folder.path} className="flex min-w-0 items-center gap-2 text-sm leading-5.25 text-row-foreground">
          <Folder className="size-4 shrink-0" />
          <span className={cx("min-w-0 truncate", deleted.has(folder.path) && "text-faint-foreground line-through")}>{madeWords(folder)}</span>
          {deleted.has(folder.path) ? (
            <span className="shrink-0 text-xs text-muted-foreground">Deleted</span>
          ) : (
            <Button variant="link-blue" size="inline" className="shrink-0" onClick={() => reveal(folder.path)}>{show}</Button>
          )}
        </p>
      ))}
    </section>
  );
}
