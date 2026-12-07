import { useRef, useState, type DragEvent } from "react";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { showToast } from "../components/toast";
import { ask } from "../daemon";
import { Spinner } from "../icons";
import { DEVICE_TOOL_WORDS as T } from "../../../shared/device-tools";
import { useViews } from "./views";

/*
 * A file dropped on a device's view, from Finder, as Xcode's and Android Studio's take one (crates/cli/src/sim/dropped.rs):
 * an .app (iOS) or .apk (Android) installs and starts, any other file goes onto the device. Each file in turn, its
 * progress on the view, a failure in the tool's own words until dismissed.
 */

type Work = { name: string; app: boolean; error?: string };

const nameOf = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;
const isApp = (name: string) => /\.(app|apk)$/i.test(name);

export function useDeviceDrop(device: { id: string; platform: string }, enabled: boolean) {
  const { project } = useViews();
  const [over, setOver] = useState(false);
  const [work, setWork] = useState<Work | null>(null);
  const queue = useRef<string[]>([]);
  const files = (event: DragEvent) => event.dataTransfer.types.includes("Files");

  const next = () => {
    const path = queue.current.shift();
    if (!path) return setWork((now) => (now?.error ? now : null));
    const name = nameOf(path);
    setWork({ name, app: isApp(name) });
    ask({ op: "sim_control", project, device: device.id, control: "drop", path }, (reply) => {
      if (!reply.ok) {
        queue.current = [];
        return setWork({ name, app: isApp(name), error: String(reply.error) });
      }
      showToast(String(reply.text), { tone: "success" });
      next();
    });
  };

  const handlers = enabled
    ? {
        "data-drop": "device",
        onDragOver: (event: DragEvent) => {
          if (!files(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
          setOver(true);
        },
        onDragLeave: (event: DragEvent) => !event.currentTarget.contains(event.relatedTarget as Node | null) && setOver(false),
        onDrop: (event: DragEvent) => {
          if (!files(event)) return;
          event.preventDefault();
          setOver(false);
          const paths = [...event.dataTransfer.files].map((file) => window.brigadier?.pathForFile(file) ?? "").filter(Boolean);
          const idle = queue.current.length === 0 && (!work || work.error);
          queue.current.push(...paths);
          if (idle) next();
        },
      }
    : {};

  const ios = device.platform === "ios";
  const overlay = (over || work) && (
    <div data-slot="device-drop" className={cx("pointer-events-none absolute inset-0 z-10 flex items-center justify-center p-3", over && "rounded-surface border-2 border-dashed border-link bg-picked")}>
      {over ? (
        <span className="rounded-badge bg-foreground px-2 py-1 text-center text-xs font-medium text-background">{T.dropHere(ios)}</span>
      ) : work?.error ? (
        <div role="alert" className="pointer-events-auto flex max-w-full flex-col items-center gap-2 rounded-surface bg-menu p-3 text-center shadow-overlay">
          <p className="text-sm font-medium">{T.dropFailed(work.name)}</p>
          <ErrorLine error={work.error} wrap />
          <Button size="sm" variant="soft" onClick={() => setWork(null)}>
            {T.dismiss}
          </Button>
        </div>
      ) : (
        work && (
          <span role="status" className="flex max-w-full items-center gap-1.5 rounded-badge bg-foreground px-2 py-1 text-xs font-medium text-background">
            <Spinner className="size-icon-sm shrink-0 motion-safe:animate-spin" />
            <span className="truncate">{work.app ? T.installing(work.name) : T.adding(work.name)}</span>
          </span>
        )
      )}
    </div>
  );
  return { handlers, overlay };
}
