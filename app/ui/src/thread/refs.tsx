import { PreviewCard } from "@base-ui/react/preview-card";
import { type ComponentProps, createContext, type ReactElement, type ReactNode, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { SessionOfThread } from "../accounts/limit";
import { ChipContext, ComposerChip, type OpenKind } from "../components/composer/chip";
import type { Chip } from "../components/composer/draft";
import { ask, useFolderChat, useRow } from "../daemon";
import { STATE_WORDS } from "../landing/pr-words";
import { openPr } from "../panel/open";
import { PrHoverCard } from "../pull-requests/hover-card";
import { pastedRef } from "../pull-requests/route";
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

// Each read of an image's copy gets its own address: the copy's may hold a newer picture.
let peeks = 0;
type Hit = { path: string; at: string; folder: boolean; image: boolean; outside?: boolean };
const RefsContext = createContext<((word: string, label?: ReactNode, plain?: ReactNode) => ReactNode) | null>(null);
const SESSION_ID = /^s(?:-[a-z0-9]+){2}$/;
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
  return row ? chip({ kind: "mention", id: row.id, type: row.worker ? "worker" : "chat", label: row.title || "New session" }) : plain;
}

/**
 * A file link's click, the same in a lead's thread and a worker's [D290]: an image, wherever it is, in the viewer;
 * any other file or folder outside the checkout in Finder; one in it in a preview tab.
 */
function openHit(owner: string, hit: Hit, line?: string) {
  const failed = (reply: Record<string, any>) => !reply.ok && showToast(String(reply.error ?? `Couldn't open ${hit.path}`), { tone: "error" });
  const reveal = () => void daemonRun(["attach", owner, "reveal", hit.at]).then(failed);
  if (hit.image) {
    // Its copy is this Mac's page's alone (`peek`), read anew each time. One the viewer can't draw (too large, unreadable,
    // not a picture after all) is still there: it shows in Finder, to open on the Mac.
    return void daemonRun(["attach", owner, "peek", hit.at]).then(async (reply) => {
      const url = reply.ok ? `${urlOf(owner, reply.id)}?peek${++peeks}` : "";
      if (url && (await drawable(url))) viewImage([{ name: hit.at.split("/").pop() ?? "Image", url, reveal }], 0);
      else reveal();
    }, reveal);
  }
  if (hit.outside) return reveal();
  openFile(owner, hit.path, { line: line ? Number(line) : undefined, preview: true });
}

/**
 * An answer's refs: the files and folders its words name in the session's checkout (Rust's, resolved live as it streams
 * and refreshed once whole), its PRs from the card's list, its sessions, its `/` commands and skills as the composer
 * lists them. A file draws as a link [D113]; the rest as the composer's chip; anything the session doesn't know stays text [D251].
 */
export function AnswerRefs({ text, done, children }: { text: string; done: boolean; children: ReactNode }) {
  const session = useContext(SessionOfThread);
  const owner = session?.id;
  const offline = session?.offline ?? false;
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
  }, [owner, offline, text, done]);
  useEffect(() => () => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
  }, [owner]);
  // A folder chat's bare number names no repository.
  const prs = useFolderChat(owner) ? undefined : ownerRow?.prs?.prs;
  const value = useMemo(() => {
    if (!owner) return null;
    const commands = new Map((listed ?? []).map((command) => [command.id, command]));
    const byLabel = new Map<string, NonNullable<typeof listed>[number]>();
    for (const each of listed ?? []) {
      byLabel.set(each.label, each);
      if (each.label.startsWith("/")) byLabel.set(each.label.slice(1), each);
    }
    const open = (kind: OpenKind, id: string, name?: string) => openChip(owner, kind, id, commands.get(id), daemonRun, name);
    const chip = (each: Chip) => (
      <ChipContext value={{ onOpen: open, commands }}>
        <ComposerChip chip={each} />
      </ChipContext>
    );
    return (word: string, label?: ReactNode, plain?: ReactNode): ReactNode => {
      if (/^#\d+$/.test(word)) {
        const hits = prs?.filter((pr) => pr.number === Number(word.slice(1))) ?? [];
        return hits.length === 1 ? <PrRef owner={owner} pr={hits[0]!} /> : null;
      }
      const command = byLabel.get(word);
      if (command) return chip({ kind: "command", id: command.id, type: command.kind, label: command.chip ?? command.label });
      if (word !== owner && SESSION_ID.test(word)) return <SessionRef id={word} plain={plain} chip={chip} />;
      const line = LINE.exec(word)?.[1]?.split(":")[1];
      // Its own entries only: `constructor` isn't a file.
      const asked = word.replace(LINE, "");
      const hit = Object.hasOwn(found, asked) ? found[asked] : undefined;
      if (hit?.folder && !hit.outside) return chip({ kind: "mention", id: hit.path, type: "folder", label: hit.path });
      const file = hit && <FileRef word={label ?? word} open={() => openHit(owner, hit, line)} />;
      if (hit?.image) return <ImageHoverCard owner={owner} at={hit.at}>{file as ReactElement}</ImageHoverCard>;
      if (file) return file;
      return null;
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
      className="inline cursor-pointer rounded-xs text-chat-link focus-visible:focus-ring"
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

/** A PR the session knows, as its card row: the state's icon and colour, the number, opening its tab [D251]. */
function PrRef({ owner, pr }: { owner: string; pr: Pr }) {
  const state = pr.state === "open" && pr.draft ? "draft" : pr.state;
  const { Icon, tint } = PR_LOOK[state];
  const ref = pr.url && pastedRef(pr.url);
  const link = (
    <button type="button" data-slot="composer-chip" title={ref ? undefined : `${pr.title} · ${STATE_WORDS[state]}`} onClick={() => openPr(owner, pr)} className="inline cursor-pointer rounded-xs text-link focus-visible:focus-ring">
      <Icon className={`mr-0.5 inline-block size-icon-sm align-icon ${tint}`} />#{pr.number}
    </button>
  );
  return ref ? <PrHoverCard refName={ref}>{link}</PrHoverCard> : link;
}
