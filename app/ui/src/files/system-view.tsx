import { type ReactNode, useState } from "react";

import { baseName, FILE_WORDS, fileKind, formatBytes, PICTURE, SOUND_FILE, VIDEO_FILE } from "../../../shared/files";
import { Button } from "../components/button";
import { FileIcon } from "../icons/file-types";
import { openIn, reveal, showIn } from "./open-with";
import { type Opener, system, useAddress, useSystem } from "./system";
import type { CheckoutFile } from "./types";

const quickLook = () => window.brigadier?.platform === "darwin";

/** A file with no view of ours: the picture the system makes of it, what it is, and the ways to open it. `why`: what we couldn't do with it. */
export function FileCard({ file, path, why }: { file: CheckoutFile; path: string; why?: string }) {
  const picture = useSystem<string>("picture", file);
  const app = useSystem<Opener[]>("apps", file)?.[0];
  const name = baseName(path);
  const about = [fileKind(path), file.size !== null && formatBytes(file.size)].filter(Boolean).join(" · ");
  const image = picture && <img src={picture} alt={`Preview of ${name}`} className="min-h-0 max-w-full rounded-control border border-border object-contain" />;
  return (
    <div data-slot="file-card" className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 p-6">
      {image ? (
        quickLook() ? (
          <button type="button" aria-label={`Quick Look at ${name}`} title="Quick Look" onClick={() => void system.look(file.at)} className="flex min-h-0 max-w-full cursor-pointer justify-center rounded-control focus-visible:focus-ring">
            {image}
          </button>
        ) : (
          <div className="flex min-h-0 max-w-full justify-center">{image}</div>
        )
      ) : (
        <span aria-hidden className="flex size-12 shrink-0 items-center justify-center rounded-control bg-fill-subtle">
          {app?.icon ? <img src={app.icon} alt="" className="size-6" /> : <FileIcon name={path} />}
        </span>
      )}
      <div className="flex max-w-full shrink-0 flex-col items-center gap-0.5 text-center text-sm">
        <p className="max-w-full truncate font-medium" title={name}>
          {name}
        </p>
        <p className="text-label text-muted-foreground tabular-nums">{about}</p>
        {(why || picture === null) && <p className="text-label text-muted-foreground">{why ?? FILE_WORDS.noPreview}</p>}
      </div>
      <div className="flex shrink-0 flex-wrap justify-center gap-2">
        <Button variant="soft" size="sm" onClick={() => void openIn(file.at)}>
          {app ? `Open in ${app.name}` : "Open in its app"}
        </Button>
        <Button variant="soft" size="sm" onClick={() => void reveal(file.at)}>
          {showIn()}
        </Button>
      </div>
    </div>
  );
}

/** A sound, video, PDF or picture. One that changes while it's open is held as it was, so it never stops or jumps; a picture shows its latest. */
export function Media({ file, path }: { file: CheckoutFile; path: string }) {
  const [held, setHeld] = useState(file);
  const picture = PICTURE.test(path);
  const shown = picture ? file : held;
  const src = useAddress(shown);
  const [failed, setFailed] = useState<string | null>(null);
  const name = baseName(path);
  const fail = () => setFailed(src ?? null);
  let view: ReactNode;
  if (src === null || (src && failed === src)) view = <FileCard file={file} path={path} why={picture ? FILE_WORDS.cantShow : FILE_WORDS.cantPlay} />;
  else if (!src) view = <div aria-busy className="flex-1" />;
  else if (/\.pdf$/i.test(path)) view = <iframe key={src} src={src} title={name} className="min-h-0 w-full flex-1 border-0" />;
  else
    view = (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 overflow-auto p-4">
        {picture ? (
          <img src={src} alt={name} onError={fail} className="max-h-full max-w-full object-contain" />
        ) : VIDEO_FILE.test(path) ? (
          <video key={src} src={src} controls playsInline onError={fail} className="max-h-full max-w-full rounded-control" />
        ) : (
          <>
            <p className="max-w-full truncate text-sm font-medium">{name}</p>
            <audio key={src} src={src} controls onError={fail} aria-label={name} className="w-full max-w-reading" />
          </>
        )}
      </div>
    );
  return (
    <>
      {shown.stamp !== file.stamp && (
        <div role="status" className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-1.5 text-xs text-muted-foreground">
          This file has changed since you opened it
          <Button variant="link-blue" size="inline" onClick={() => setHeld(file)}>
            Show latest
          </Button>
        </div>
      )}
      {view}
    </>
  );
}

/** Whether `path` is one `Media` shows. */
export const isMedia = (path: string) => /\.pdf$/i.test(path) || PICTURE.test(path) || VIDEO_FILE.test(path) || SOUND_FILE.test(path);
