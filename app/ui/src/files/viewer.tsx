import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";

import { Button } from "../components/button";
import { CopyButton } from "../components/copy-button";
import { cx } from "../components/cx";
import { EmptyState } from "../components/empty-state";
import { TooltipIconButton } from "../components/icon-button";
import { Segmented } from "../components/segmented";
import { Skeleton } from "../components/skeleton";
import { showToast } from "../components/toast";
import { ChatCompose, FolderOpen, Globe } from "../icons";
import { FileIcon } from "../icons/file-types";
import { matches as isShortcut } from "../shortcuts";
import { ask, useResting } from "../daemon";
import { readFrom, sourceArgs, type Target, useGit } from "../panel/git";
import { askAbout } from "../session/files";
import { CHAT, openFile, openTab, selectTab } from "../shell/tab-store";
import { FileLinks, Markdown } from "../thread/markdown";
import "../thread/markdown.css";
import { CodeLines } from "./code-lines";
import { openIn, OpenWith } from "./open-with";
import { system } from "./system";
import { FileCard, isMedia, Media } from "./system-view";
import { TableView } from "./table";
import { baseName, dirName } from "./tree";
import type { FileRead } from "./types";
import { FILE_WORDS, fileManager, formatBytes, PAGE_FILE, TABLE_FILE } from "../../../shared/files";

export { formatBytes };

/**
 * A file tab, ported from the old FileTabView [D48, D1002]: one of the checkout's files, read only, with its line
 * numbers and colours, ⌘F to find in it and ⌃G to go to a line. It opens as a main-area tab [D1032]; Rust reads the
 * file (step 2.17), so this view only shows `read`.
 */

const MARKDOWN = /\.(md|markdown|mdx)$/i;
/** Text only by its bytes: a document the system draws. */
const RICH = /\.rtf$/i;
type View = "formatted" | "source";
const VIEWS = [
  { value: "formatted", label: "Formatted" },
  { value: "source", label: "Source" },
] as const;
const TABLE_VIEWS = [
  { value: "formatted", label: "Table" },
  { value: "source", label: "Text" },
] as const;

/** `href` from the file at `path`, as a checkout path: from its folder, or the root for `/…`; never above the root. */
function within(path: string, href: string): string {
  // Each folder's name escaped, so a `#`, `?` or `%` in it is its name's.
  const dir = dirName(path).split("/").map(encodeURIComponent).join("/");
  const at = new URL(href, `file:///${dir && `${dir}/`}`).pathname.slice(1);
  try {
    return decodeURIComponent(at);
  } catch {
    return at;
  }
}

/** A checkout image as a `data:` URL, read by Rust inside the checkout as the file itself is, links followed [D1002]. */
const imageUrl = (target: Target | null, path: string) =>
  new Promise<string | null>((done) => (target ? ask({ op: "run", args: sourceArgs(target, "image", path) }, (reply) => done(reply.ok ? reply.url : null)) : done(null)));

export function FileViewer({
  owner,
  chat,
  mention,
  path,
  read,
  again,
  line = null,
  reveal = 0,
  active,
}: {
  /** Whose checkout the file is in, so its relative links and images are its; left out for a file that isn't a checkout's. */
  owner?: string;
  /** Whose tabs it's among: a page opens beside it, and a question about it goes in this chat's message. */
  chat: string;
  /** The path the agent knows it by, to ask about it; left out for one that's still in the message. */
  mention?: string;
  /** The file's path in the checkout. */
  path: string;
  read: FileRead;
  /** Reads it once more. */
  again: () => void;
  /** A line to mark and bring into view, asked again with a new `reveal`. */
  line?: number | null;
  reveal?: number;
  /** The tab is in front: ⌘F and ⌃G are its. */
  active: boolean;
}) {
  const file = read.state === "read" ? read.file : null;
  // A read that answers within a moment shows with no skeleton before it, as VS Code's does [D1310].
  const [slow, setSlow] = useState(false);
  const loading = read.state === "loading";
  useEffect(() => {
    setSlow(false);
    if (!loading) return;
    const timer = setTimeout(() => setSlow(true), 150);
    return () => clearTimeout(timer);
  }, [loading, path]);
  // A markdown file opens drawn, as the thread draws it, and a CSV as a table; a line asked for, ⌘F or ⌃G shows the text, where they work.
  const views = MARKDOWN.test(path) ? VIEWS : TABLE_FILE.test(path) ? TABLE_VIEWS : null;
  const [view, setView] = useState<View>(line === null ? "formatted" : "source");
  const asked = `${path}:${line}:${reveal}`;
  const [seen, setSeen] = useState(asked);
  if (seen !== asked) {
    setSeen(asked);
    if (line !== null || !seen.startsWith(`${path}:`)) setView(line === null ? "formatted" : "source");
  }
  const formatted = views !== null && view === "formatted";
  const { target: watched, version } = useGit(owner);
  const target = readFrom(watched, owner);
  const from = target && JSON.stringify(target);
  // New on each watch read that changed something, so an image made or changed since is read again.
  const links = useMemo(
    () => (owner === undefined ? null : { open: (href: string) => openFile(owner, within(path, href), { preview: true }), image: (src: string) => imageUrl(target, within(path, src)) }),
    [owner, path, from, version],
  );
  const resting = useResting();
  useEffect(() => {
    if (!active || resting || !formatted) return;
    // Left for CodeLines, mounted hidden, to open its find or go-to-line box.
    const onKeyDown = (event: KeyboardEvent) => (isShortcut(event, "find") || isShortcut(event, "go-to-line")) && setView("source");
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, resting, formatted]);
  const updated = useUpdated(path, file?.stamp);
  const askAboutIt = () => {
    if (!askAbout(chat, { kind: "mention", type: "file", id: mention!, label: mention! })) return void showToast("This chat has no message box to ask in.");
    selectTab(chat, CHAT);
  };
  const showPage = async () => {
    const url = await system.page(file!.at);
    if (url) openTab(chat, "browser", url);
    else showToast("Couldn't show this file as a page.", { tone: "error", report: false });
  };
  // By its name, as a PDF needn't hold a NUL for the binary test.
  const media = isMedia(path);
  const text = media || RICH.test(path) ? null : (file?.text ?? null);
  return (
    <div data-slot="file-tab" className="flex min-h-0 flex-1 flex-col">
      <CodeFileHeader
        path={path}
        gone={read.state === "gone"}
        actions={
          <>
            {file && <OpenWith at={file.at} />}
            {mention !== undefined && (
              <TooltipIconButton tooltip={FILE_WORDS.ask} size="icon-sm" onClick={askAboutIt}>
                <ChatCompose />
              </TooltipIconButton>
            )}
          </>
        }
      >
        {updated && (
          <span role="status" className="shrink-0 text-xs text-muted-foreground">
            Updated
          </span>
        )}
        {views && text !== null && <Segmented label="View" value={view} options={views} onChange={setView} />}
        {PAGE_FILE.test(path) && file && (
          <Button variant="soft" size="xs" onClick={() => void showPage()}>
            <Globe />
            Show page
          </Button>
        )}
        {file && file.size !== null && <span className="shrink-0 text-xs text-muted-foreground">{formatBytes(file.size)}</span>}
      </CodeFileHeader>
      {loading && !slow ? (
        <div aria-busy className="flex-1" />
      ) : loading ? (
        <div aria-busy className="flex flex-col gap-2 px-4 py-3">
          <p role="status" className="text-xs text-muted-foreground">
            {FILE_WORDS.opening}
          </p>
          {["w-1/3", "w-1/2", "w-2/5", "w-3/5", "w-1/4", "w-1/2"].map((width, index) => (
            // The same widths repeat; their order never changes.
            <Skeleton key={index} className={`h-3 ${width}`} />
          ))}
        </div>
      ) : read.state === "gone" ? (
        <Stopped title={read.carried ? "This file isn't in this chat's copy" : FILE_WORDS.gone} detail={read.carried ? undefined : FILE_WORDS.goneDetail} again={again} />
      ) : read.state === "failed" ? (
        <Stopped title={FILE_WORDS.failed} detail={read.error} again={again} />
      ) : file!.size === 0 ? (
        <EmptyState variant="centered" as="div" title={FILE_WORDS.empty} className="m-auto" />
      ) : media ? (
        <Media key={file!.at} file={file!} path={path} />
      ) : text === null ? (
        <FileCard file={file!} path={path} />
      ) : (
        <>
          {file!.truncated && (
            <p className="shrink-0 border-b border-border px-4 py-1.5 text-xs text-muted-foreground">
              This file is too large to show whole: here is the first {formatBytes(text.length)} of {formatBytes(file!.size ?? 0)}.{" "}
              <Button variant="link-blue" size="inline" onClick={() => void openIn(file!.at)}>
                Open the whole file
              </Button>
            </p>
          )}
          {formatted && views === TABLE_VIEWS && <TableView key={path} text={text} path={path} truncated={file!.truncated} />}
          {formatted && views === VIEWS && (
            <div data-selectable className="min-h-0 flex-1 overflow-y-auto">
              <div className="mx-auto w-full max-w-reading px-6 py-6 text-chat text-foreground">
                <FileLinks value={links}>
                  <Markdown text={text} keep={`file:${path}`} />
                </FileLinks>
              </div>
            </div>
          )}
          <div className={cx("flex min-h-0 flex-1 flex-col", formatted && "hidden")}>
            <CodeLines text={text} path={path} line={line} reveal={reveal} active={active && !resting} />
          </div>
        </>
      )}
    </div>
  );
}

/** Why there's no file to show, and a way to look again. */
function Stopped({ title, detail, again }: { title: string; detail?: string; again: () => void }) {
  return (
    <div className="m-auto flex max-w-reading flex-col items-center gap-2 p-4">
      <EmptyState variant="centered" as="div" title={title} detail={detail} />
      <Button variant="soft" size="sm" onClick={again}>
        {FILE_WORDS.again}
      </Button>
    </div>
  );
}

/** True for a few seconds after the file at `path` is written again while it's open. */
function useUpdated(path: string, stamp: string | undefined): boolean {
  const last = useRef({ path, stamp });
  const [updated, setUpdated] = useState(false);
  useEffect(() => {
    const before = last.current;
    last.current = { path, stamp };
    setUpdated(false);
    if (before.path !== path || !before.stamp || !stamp || before.stamp === stamp) return;
    setUpdated(true);
    const timer = setTimeout(() => setUpdated(false), 4000);
    return () => clearTimeout(timer);
  }, [path, stamp]);
  return updated;
}

/** A file's header: its icon, its name bold and its folder grey, then `children`, Copy path, Reveal in Finder and `actions`. */
export function CodeFileHeader({ path, gone, onReveal, children, actions }: { path: string; gone: boolean; onReveal?: () => void; children?: ReactNode; actions?: ReactNode }) {
  return (
    <header data-slot="code-file-header" className="flex h-panel-header shrink-0 items-center gap-2 border-b border-border px-4">
      <FileIcon name={path} />
      <h2 className="min-w-0 flex-1 truncate text-sm" title={path}>
        <span className="font-medium">{baseName(path)}</span>
        {dirName(path) && <span className="text-muted-foreground"> {dirName(path)}</span>}
      </h2>
      {children}
      <CopyButton text={path} tooltip="Copy path" size="icon-sm" />
      {onReveal && (
        <TooltipIconButton tooltip={`Reveal in ${fileManager(window.brigadier?.platform)}`} size="icon-sm" disabled={gone} onClick={onReveal}>
          <FolderOpen />
        </TooltipIconButton>
      )}
      {actions}
    </header>
  );
}
