import { useContext, useRef, useState } from "react";

import { DOWNLOAD, OPEN_TAB } from "../../../shared/code";
import { SessionOfThread } from "../accounts/limit";
import type { ButtonProps } from "../components/button";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { downloadImage } from "../components/image-save";
import { showToast } from "../components/toast";
import { ask } from "../daemon";
import { DownloadSimple, ExternalLink } from "../icons";
import { base64 } from "../session/files";
import { openAttachment } from "../shell/tab-store";

/** A card's tools that wait for the pointer or the keyboard, so a reply reads calm. */
export const QUIET = "opacity-0 group-focus-within/code:opacity-100 group-hover/code:opacity-100";

/** A finished block's code as a file: saved where the user picks, or open in a tab, from the copy Rust keeps with the session. */
export function CodeFile({ code, name, size }: { code: string; name: string; size: ButtonProps["size"] }) {
  const owner = useContext(SessionOfThread)?.id;
  const [opening, setOpening] = useState(false);
  const open = () => {
    setOpening(true);
    ask({ op: "run", args: ["attach", owner, "keep", name, "--data", base64(new TextEncoder().encode(code).buffer)] }, (reply) => {
      setOpening(false);
      if (reply.ok) openAttachment(owner!, reply.id, name);
      else showToast(reply.error ?? "Could not open this code", { tone: "error" });
    });
  };
  return (
    <>
      <TooltipIconButton tooltip={DOWNLOAD} size={size} className={QUIET} onClick={() => void downloadImage({ name, url: `data:text/plain;charset=utf-8,${encodeURIComponent(code)}` })}>
        <DownloadSimple />
      </TooltipIconButton>
      {owner && (
        <TooltipIconButton tooltip={OPEN_TAB} size={size} className={QUIET} disabled={opening} onClick={open}>
          <ExternalLink />
        </TooltipIconButton>
      )}
    </>
  );
}

/**
 * HTML or SVG as its page, in a frame of its own origin with no network (main/browser/mockupCheck.ts). It is handed the
 * code on each load and nothing it says is heard. `full`: it fills its large view.
 */
export function CodePage({ code, full }: { code: string; full?: boolean }) {
  const frame = useRef<HTMLIFrameElement>(null);
  return (
    <iframe
      ref={frame}
      src="mockup://reply/preview/page"
      title="Preview"
      sandbox="allow-scripts allow-forms"
      onLoad={() => frame.current?.contentWindow?.postMessage(code, "*")}
      className={cx("block w-full border-t border-divider", full ? "min-h-0 flex-1" : "h-60")}
    />
  );
}
