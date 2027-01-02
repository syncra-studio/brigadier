import { DotsHorizontal, Link, StopCircle } from "../../icons";
import { Volume } from "../../icons/browser";
import { DownloadSimple } from "../../icons/sidebar";
import { openSources } from "../../panel/card-sources";
import { useHasSummary } from "../../shell/summary-pane";
import { unmarked } from "../../../../shared/find";
import { copiedReply } from "../../../../shared/markdown";
import { SOURCE_WORDS, sourcesWords } from "../../../../shared/session/sources";
import { Button } from "../button";
import { TooltipIconButton } from "../icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../menu";
import { readAloud, stopReading } from "./read-aloud";

/** "3 sources": the Summary's Sources on this reply alone. An archived chat has no Summary to open. */
export function SourcesButton({ owner, turn, count }: { owner: string; turn: string; count: number }) {
  if (!useHasSummary(owner)) return null;
  return (
    // The Summary's own click outside would close it again where it floats.
    <Button data-summary-toggle={owner} variant="ghost" size="xs" title={SOURCE_WORDS.reply} onClick={() => openSources(owner, turn)}>
      <Link />
      {sourcesWords(count)}
    </Button>
  );
}

/** Saves a reply's Markdown, named by its first line, where the user picks. */
function exportMarkdown(text: string): void {
  const first = unmarked(text).split("\n").find((line) => line.trim()) ?? "";
  // What no computer takes in a file's name goes.
  const name = first.replace(/[\\/:*?"<>|\p{Cc}]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, 60).replace(/[. ]+$/, "").replace(/^\.+/, "");
  const url = URL.createObjectURL(new Blob([copiedReply(text)], { type: "text/markdown" }));
  Object.assign(document.createElement("a"), { href: url, download: `${name || "Reply"}.md` }).click();
  // The save dialog reads it after the click.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** What an answer's row has no room for; while it's read aloud, Stop is in the row itself. */
export function MoreActions({ id, text, reading }: { id: string; text: string; reading: boolean }) {
  return (
    <>
      {reading && (
        <TooltipIconButton tooltip="Stop reading" size="icon-answer" onClick={stopReading}>
          <StopCircle />
        </TooltipIconButton>
      )}
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger render={<TooltipIconButton tooltip="More actions" size="icon-answer" />}>
          <DotsHorizontal />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuItem onClick={() => exportMarkdown(text)}>
            <DownloadSimple />
            Export as Markdown
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => (reading ? stopReading() : readAloud(id, text))}>
            {reading ? <StopCircle /> : <Volume />}
            {reading ? "Stop reading" : "Read aloud"}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
