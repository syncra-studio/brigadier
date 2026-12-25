import type { ReactNode } from "react";

import { openLink, swapped } from "../../browser/links";
import { useFolderChat, useRow } from "../../daemon";
import { openIn, OpenRows } from "../../files/open-with";
import { system } from "../../files/system";
import { Globe } from "../../icons";
import { Compare } from "../../icons/review";
import { RowMenu } from "../../panel/card";
import { openReview } from "../../panel/open";
import { Counts, Line, Rows } from "../../panel/source/rows";
import { daemonRun } from "../../session/composer";
import { openAttachment } from "../../shell/tab-store";
import { openHit } from "../../thread/refs";
import { FIRST_RESULTS, type Made, MADE_WORDS, type Result, resultKey, resultKind, resultName, underAnswer } from "../../../../shared/session/made";
import { plural } from "../../../../shared/words";
import { FileTypeIcon } from "../composer/attachments";
import { copyWithToast } from "../copy-button";
import { DropdownMenuItem, DropdownMenuSeparator } from "../menu";
import { ReplyImage } from "./image";
import { ReplyPictures } from "./pictures";
import { showToast } from "../toast";

type FileResult = Extract<Result, { path: string }>;

/** In the app: a picture in the viewer, the checkout's file in its tab; one outside it, a copy of it, as only this Mac's page reads. */
async function openResult(owner: string, { path, at = path, image = false, outside }: FileResult): Promise<void> {
  if (image || !outside) return openHit(owner, { path, at, image, outside, folder: false });
  const reply = await daemonRun(["attach", owner, "peek", at]).catch(() => null);
  if (reply?.ok) openAttachment(owner, reply.id, resultName({ path }));
  else await openIn(at);
}

async function saveAs(at: string): Promise<void> {
  if (!(await system.save(at))) showToast("Couldn't save a copy of this file.", { tone: "error" });
}

/** One thing a turn made: a press opens it in the app, its "…" does the rest. The Summary's row too. */
export function ResultLine({ owner, result }: { owner: string; result: Result }) {
  const name = resultName(result);
  const line = (icon: ReactNode, title: string, onClick: Parameters<typeof Line>[0]["onClick"], menu: ReactNode) => (
    <Line icon={icon} title={title} end={resultKind(result)} onClick={onClick} action={<RowMenu label={`Actions for ${name}`}>{menu}</RowMenu>}>
      {name}
    </Line>
  );
  if (result.url !== undefined) {
    const { url } = result;
    return line(<Globe className="text-muted-foreground" />, url, (event) => openLink(url, { session: owner, swap: swapped(event) }), <DropdownMenuItem onClick={() => copyWithToast(url, "link")}>{MADE_WORDS.copyLink}</DropdownMenuItem>);
  }
  const at = result.at ?? result.path;
  return line(
    <FileTypeIcon name={name} />,
    at,
    () => void openResult(owner, result),
    <>
      <OpenRows at={at} />
      <DropdownMenuItem onClick={() => copyWithToast(at, "path")}>{MADE_WORDS.copyPath}</DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem onClick={() => void saveAs(at)}>{MADE_WORDS.saveAs}</DropdownMenuItem>
    </>,
  );
}

/** Under a finished answer: the pictures its turn made, drawn as a reply's own, then its other files and its code edits on one line, which opens Review on that turn. */
export function MadeCard({ owner, keep, made: { results, changes } }: { owner: string; /** Its answer, for its pictures. */ keep: string; made: Made }) {
  const { pictures, files } = underAnswer(results);
  // Review reads a turn from its checkout: a chat in no project has none, nor one on a folder of repos.
  const project = useRow(owner)?.project;
  const folderChat = useFolderChat(owner);
  const [first, ...more] = pictures;
  const drawn = first && (more.length ? <ReplyPictures pictures={pictures} owner={owner} keep={keep} /> : <ReplyImage src={first.src} alt={first.alt} owner={owner} keep={keep} />);
  if (!files.length && !changes) return drawn;
  return (
    <>
      {drawn}
      <section aria-label={MADE_WORDS.results} className="mt-1.5 flex max-w-card-narrow min-w-0 flex-col rounded-surface border border-code-card-edge bg-code-card p-1">
        <Rows items={files} fold={FIRST_RESULTS}>
          {(result) => <ResultLine key={resultKey(result)} owner={owner} result={result} />}
        </Rows>
        {changes && (
          <Line
            icon={<Compare className="text-muted-foreground" />}
            end={<Counts added={changes.added ?? 0} removed={changes.removed ?? 0} />}
            onClick={project && !folderChat ? () => openReview(owner, undefined, changes.scope) : undefined}
          >
            Changed {plural(changes.files, "file")}
          </Line>
        )}
      </section>
    </>
  );
}
