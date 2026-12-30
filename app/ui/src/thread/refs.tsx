import { PreviewCard } from "@base-ui/react/preview-card";
import { type ComponentProps, createContext, type ReactElement, type ReactNode, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { SessionOfThread } from "../accounts/limit";
import { ChipContext, ComposerChip, type OpenKind } from "../components/composer/chip";
import type { Chip } from "../components/composer/draft";
import { openLink, swapped } from "../browser/links";
import { ask, useFolderChat, useOnline, useRow } from "../daemon";
import { reveal as showFile } from "../files/open-with";
import { STATE_WORDS } from "../landing/pr-words";
import { PrHoverCard } from "../pull-requests/hover-card";
import type { Pr } from "../panel/types";
import { openChip, useListedCommands } from "../session/commands";
import { daemonRun } from "../session/composer";
import { openFile } from "../shell/tab-store";
import { File, PR_LOOK } from "../icons";
import { cx } from "../components/cx";
import { viewImage } from "../components/image-viewer";
import { drawable } from "../components/thread/image";
import { menuSurface } from "../components/menu";
import { Skeleton } from "../components/skeleton";
import { showToast } from "../components/toast";
import { urlOf } from "../session/files";
import { LINE, pathsSeen, refPaths, sawPaths, subscribePaths } from "../../../shared/markdown";
import { pastedRef } from "../../../shared/prs";
import { commandsByLabel, hitOf, lineOf, prNumber, SESSION_ID } from "../../../shared/refs";

// Each read of an image's copy gets its own address: the copy's may hold a newer picture.
let peeks = 0;
export type Hit = { path: string; at: string; folder: boolean; image: boolean; outside?: boolean };
const RefsContext = createContext<((word: string, label?: ReactNode, plain?: ReactNode) => ReactNode) | null>(null);
const PATH_BATCH = 200;
const askedFor = new Map<string, Set<string>>();
const queuedFor = new Map<string, Set<string>>();

function flushPaths(owner: string) {
  const pending = queuedFor.get(owner);
  queuedFor.delete(owner);
  if (!pending?.size) return;
  const all = [...pending];
  for (let at = 0; at < all.length; at += PATH_BATCH) {
    const paths = all.slice(at, at + PATH_BATCH);
    ask({ op: "paths", owner, paths }, (reply) => {
      if (reply.ok) return sawPaths(owner, paths, reply.found);
      const asked = askedFor.get(owner);
      if (asked) for (const path of paths) asked.delete(path);
    });
  }
}

/** Coalesces `paths` asks per session across mounted messages into one microtask batch. */
function requestPaths(owner: string, paths: readonly string[], force: boolean) {
  let asked = askedFor.get(owner);
  if (!asked) askedFor.set(owner, (asked = new Set()));
  let queue = queuedFor.get(owner);
  const scheduled = Boolean(queue);
  for (const path of paths) {
    if (!force && asked.has(path)) continue;
    asked.add(path);
    if (!queue) queuedFor.set(owner, (queue = new Set()));
    queue.add(path);
  }
  if (queue && !scheduled) queueMicrotask(() => flushPaths(owner));
}

function SessionRef({ id, plain, chip }: { id: string; plain: ReactNode; chip: (each: Chip) => ReactNode }) {
  const row = useRow(id);
  return row ? chip({ kind: "mention", id: row.id, type: row.worker ? "worker" : "chat", label: row.title || "New chat" }) : plain;
}

/**
 * A file link's click, the same in a lead's thread and a worker's [D290]: an image, wherever it is, in the viewer;
 * any other file or folder outside the checkout in Finder; one in it in a preview tab.
 */
export function openHit(owner: string, hit: Hit, line?: number) {
  const reveal = () => void showFile(hit.at);
  if (hit.image) {
    // Its copy is this Mac's page's alone (`peek`), read anew each time. One the viewer can't draw (too large, unreadable,
    // not a picture after all) is still there: it shows in Finder, to open on the Mac.
    return void daemonRun(["attach", owner, "peek", hit.at]).then(async (reply) => {
      const url = reply.ok ? `${urlOf(owner, reply.id)}?peek${++peeks}` : "";
      if (url && (await drawable(url))) viewImage([{ name: hit.at.split("/").pop() ?? "Image", url, reveal }], 0);
      else reveal();
    }, reveal);
  }
  if (hit.outside || hit.folder) return reveal();
  openFile(owner, hit.path, { line, preview: true });
}

// A click can beat the batch, or the agent may have written the file since the last lookup.
function resolveLink(owner: string, word: string) {
  const path = word.replace(LINE, "");
  ask({ op: "paths", owner, paths: [path] }, (reply) => {
    const hit = reply.ok && hitOf<Hit>(reply.found, word);
    if (hit) openHit(owner, hit, lineOf(word));
    else showToast(reply.error ?? `Couldn't find ${path}`, { tone: "error", report: false });
  });
}

/**
 * An answer's refs: the files and folders its words name in the session's checkout (Rust's, resolved live as it streams
 * and refreshed once whole), its PRs from the card's list, its sessions, its `/` commands and skills as the composer
 * lists them. An explicit file link can be tried even before the lookup returns. Other unknown words stay text [D251].
 */
export function AnswerRefs({ text, done, children }: { text: string; done: boolean; children: ReactNode }) {
  const session = useContext(SessionOfThread);
  const owner = session?.id;
  const offline = session?.offline ?? false;
  const daemon = useOnline();
  const ownerRow = useRow(owner);
  const listed = useListedCommands(owner);
  const found = useSyncExternalStore(subscribePaths, () => pathsSeen<Hit>(owner));
  const latest = useRef({ owner, text, offline });
  latest.current = { owner, text, offline };
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!owner || offline) return;
    if (done) {
      window.clearTimeout(timer.current);
      timer.current = undefined;
      const paths = refPaths(text);
      if (paths.length) requestPaths(owner, paths, true);
      return;
    }
    // While streaming, throttle (not debounce) so continuous tokens still resolve completed links live.
    if (timer.current !== undefined) return;
    timer.current = window.setTimeout(() => {
      timer.current = undefined;
      const now = latest.current;
      if (!now.owner || now.offline) return;
      const paths = refPaths(now.text);
      if (paths.length) requestPaths(now.owner, paths, false);
    }, 150);
  }, [owner, offline, daemon, text, done]);
  useEffect(() => () => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
  }, [owner]);
  // A folder chat's bare number names no repository.
  const prs = useFolderChat(owner) ? undefined : ownerRow?.prs?.prs;
  const value = useMemo(() => {
    if (!owner) return null;
    const commands = new Map((listed ?? []).map((command) => [command.id, command]));
    const byLabel = commandsByLabel(listed);
    const open = (kind: OpenKind, id: string, name?: string) => openChip(owner, kind, id, commands.get(id), daemonRun, name);
    const chip = (each: Chip) => (
      <ChipContext value={{ onOpen: open, commands }}>
        <ComposerChip chip={each} />
      </ChipContext>
    );
    return (word: string, label?: ReactNode, plain?: ReactNode): ReactNode => {
      const number = prNumber(word);
      if (number !== null) {
        const hits = prs?.filter((pr) => pr.number === number) ?? [];
        return hits.length === 1 ? <PrRef pr={hits[0]!} /> : null;
      }
      const command = byLabel.get(word);
      if (command) return chip({ kind: "command", id: command.id, type: command.kind, label: command.chip ?? command.label });
      if (word !== owner && SESSION_ID.test(word)) return <SessionRef id={word} plain={plain} chip={chip} />;
      const line = lineOf(word);
      const hit = hitOf(found, word);
      if (hit?.folder && !hit.outside) return chip({ kind: "mention", id: hit.path, type: "folder", label: hit.path });
      if (!hit && !label) return null;
      const file = <FileRef word={label ?? word} open={() => hit ? openHit(owner, hit, line) : resolveLink(owner, word)} />;
      return hit?.image ? <ImageHoverCard owner={owner} at={hit.at}>{file}</ImageHoverCard> : file;
    };
  }, [owner, prs, listed, found]);
  return <RefsContext value={value}>{children}</RefsContext>;
}

/** A word `remarkRefs` marked, a whole inline code or a link's target (`label` its words): its chip when the session knows it, else `plain`. */
export function RefWord({ word, label, plain }: { word: string; label?: ReactNode; plain: ReactNode }) {
  return useContext(RefsContext)?.(word, label, plain) ?? plain;
}

/** A file the answer names: a blue link with a file icon, opening it in a preview tab [D113]. `hover`: what a card around it gives its trigger. */
export function FileRef({ word, open, ...hover }: { word: ReactNode; open: () => void } & Omit<ComponentProps<"button">, "type" | "className" | "children">) {
  return (
    <button
      type="button"
      {...hover}
      onClick={(event) => {
        hover.onClick?.(event);
        open();
      }}
      className="inline cursor-pointer rounded-xs text-link hover:text-link-hover focus-visible:focus-ring"
    >
      <File className="me-0.5 inline-block size-icon-sm align-icon" />
      {word}
    </button>
  );
}

/**
 * An image link's hover card: the picture, small, as the PR link's card shows its PR. Asked for when the card opens,
 * from a copy only this Mac's page reads (`attach peek`), and again each time, as the agent may have changed it.
 */
function ImageHoverCard({ owner, at, children }: { owner: string; at: string; children: ReactElement }) {
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState<{ url?: string; error?: string }>({});
  useEffect(() => {
    if (!open) return;
    let live = true;
    // The last one shown may be old by now.
    setShown({});
    void daemonRun(["attach", owner, "hover", at]).then(
      (reply) => live && setShown(reply.ok ? { url: `${urlOf(owner, reply.id)}?peek${++peeks}` } : { error: String(reply.error ?? "Unable to load this image") }),
      () => live && setShown({ error: "Unable to load this image" }),
    );
    return () => void (live = false);
  }, [open, owner, at]);
  return (
    <PreviewCard.Root open={open} onOpenChange={setOpen}>
      <PreviewCard.Trigger render={children} />
      <PreviewCard.Portal>
        <PreviewCard.Positioner side="top" sideOffset={6} className="z-popup">
          <PreviewCard.Popup className={cx(menuSurface, "p-1")}>
            {shown.url ? (
              <img src={shown.url} alt={at.split("/").pop()} onError={() => setShown({ error: "Unable to load this image" })} className="block max-h-64 max-w-80 rounded-control object-contain" />
            ) : shown.error ? (
              <span className="block px-2 py-1 text-sm text-muted-foreground">{shown.error}</span>
            ) : (
              <Skeleton className="size-40" />
            )}
          </PreviewCard.Popup>
        </PreviewCard.Positioner>
      </PreviewCard.Portal>
    </PreviewCard.Root>
  );
}

/** A PR the session knows, as its card row: the state's icon and colour, the number, opening its page in the chat in front [D251]. */
function PrRef({ pr }: { pr: Pr }) {
  const state = pr.state === "open" && pr.draft ? "draft" : pr.state;
  const { Icon, tint } = PR_LOOK[state];
  const ref = pr.url && pastedRef(pr.url);
  const link = (
    <button type="button" data-slot="composer-chip" title={ref ? undefined : `${pr.title} · ${STATE_WORDS[state]}`} onClick={(event) => pr.url && openLink(pr.url, { swap: swapped(event), inApp: true })} className="inline cursor-pointer rounded-xs text-link focus-visible:focus-ring">
      <Icon className={`mr-0.5 inline-block size-icon-sm align-icon ${tint}`} />#{pr.number}
    </button>
  );
  return ref ? <PrHoverCard refName={ref}>{link}</PrHoverCard> : link;
}
