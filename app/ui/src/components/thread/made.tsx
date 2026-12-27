import type { ReactNode } from "react";

import { openLink, swapped } from "../../browser/links";
import { openIn, OpenRows } from "../../files/open-with";
import { system } from "../../files/system";
import { Globe } from "../../icons";
import { RowMenu } from "../../panel/card";
import { Line } from "../../panel/source/rows";
import { daemonRun } from "../../session/composer";
import { openAttachment } from "../../shell/tab-store";
import { openHit } from "../../thread/refs";
import { MADE_WORDS, type Result, resultKind, resultName, underAnswer } from "../../../../shared/session/made";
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

/** One thing a turn made: a press opens it in the app, its "…" does the rest. */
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

/** Under a finished answer: the pictures its turn made, drawn as a reply's own. */
export function MadePictures({ owner, keep, results }: { owner: string; /** Its answer, for its pictures. */ keep: string; results?: Result[] }) {
  const pictures = underAnswer(results);
  const [first, ...more] = pictures;
  if (!first) return null;
  return more.length ? <ReplyPictures pictures={pictures} owner={owner} keep={keep} /> : <ReplyImage src={first.src} alt={first.alt} owner={owner} keep={keep} />;
}
