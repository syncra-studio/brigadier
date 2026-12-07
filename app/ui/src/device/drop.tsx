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
 * progress on the view; a failure in the tool's own words stays till dismissed while the files after it go on, each with
 * its own result.
 */

type Work = { name: string; app: boolean };
type Failed = { name: string; error: string };

const nameOf = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;
const isApp = (name: string) => /\.(app|apk)$/i.test(name);

export function useDeviceDrop(device: { id: string; platform: string }, enabled: boolean) {
  const { project } = useViews();
  const [over, setOver] = useState(false);
  const [work, setWork] = useState<Work | null>(null);
  const [failed, setFailed] = useState<Failed[]>([]);
  const queue = useRef<string[]>([]);
  const busy = useRef(false);
  const files = (event: DragEvent) => event.dataTransfer.types.includes("Files");

  const next = () => {
    const path = queue.current.shift();
    busy.current = Boolean(path);
    if (!path) return setWork(null);
    const name = nameOf(path);
    setWork({ name, app: isApp(name) });
    ask({ op: "sim_control", project, device: device.id, control: "drop", path }, (reply) => {
      if (reply.ok) showToast(String(reply.text), { tone: "success" });
      else setFailed((all) => [...all, { name, error: String(reply.error) }]);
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
          queue.current.push(...paths);
          if (!busy.current) next();
        },
      }
    : {};

  const ios = device.platform === "ios";
  const overlay = (over || work || failed.length > 0) && (
    <div data-slot="device-drop" className={cx("pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 p-3", over && "rounded-surface border-2 border-dashed border-link bg-picked")}>
      {over ? (
        <span className="rounded-badge bg-foreground px-2 py-1 text-center text-xs font-medium text-background">{T.dropHere(ios)}</span>
      ) : (
        <>
          {failed.length > 0 && (
            <div role="alert" className="pointer-events-auto flex max-h-full max-w-full flex-col items-center gap-2 overflow-y-auto rounded-surface bg-menu p-3 text-center shadow-overlay">
              {failed.map((each, at) => (
                <div key={at} className="flex flex-col items-center gap-1">
                  <p className="text-sm font-medium">{T.dropFailed(each.name)}</p>
                  <ErrorLine error={each.error} wrap />
                </div>
              ))}
              <Button size="sm" variant="soft" onClick={() => setFailed([])}>
                {T.dismiss}
              </Button>
            </div>
          )}
          {work && (
            <span role="status" className="flex max-w-full items-center gap-1.5 rounded-badge bg-foreground px-2 py-1 text-xs font-medium text-background">
              <Spinner className="size-icon-sm shrink-0 motion-safe:animate-spin" />
              <span className="truncate">{work.app ? T.installing(work.name) : T.adding(work.name)}</span>
            </span>
          )}
        </>
      )}
    </div>
  );
  return { handlers, overlay };
}
