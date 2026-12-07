import { cx } from "../components/cx";
import { EmptyState } from "../components/empty-state";
import { DEVICE_WORDS as W, type LogLine } from "../../../shared/device";

/**
 * The device's log list, the one every view shows from its Logs toggle: beside the screen where the view is wide, under
 * it where it's narrow (a panel card, a window), and over the phone's lower part in a picture in picture, whose size
 * (theme.css's width cap, the Pips' clip) has no room for a pane more.
 */
export function DeviceLogs({ logs, pip = false }: { logs: LogLine[]; pip?: boolean }) {
  return (
    <aside
      aria-label={W.logs}
      data-slot="device-logs"
      className={cx(
        "flex shrink-0 flex-col",
        pip ? "absolute inset-x-1 bottom-1 z-10 h-2/5 rounded-surface bg-menu shadow-overlay" : "h-56 border-t border-divider @2xl:h-auto @2xl:w-80 @2xl:border-t-0 @2xl:border-l",
      )}
    >
      {!pip && <div className="flex h-control-lg shrink-0 items-center px-3 text-label font-medium">{W.logs}</div>}
      {logs.length === 0 ? (
        <EmptyState title={W.noLogs} className="px-3" />
      ) : (
        <ol className={cx("min-h-0 flex-1 overflow-y-auto px-3 pb-3 font-mono text-code", pip && "pt-2")}>
          {logs.map((line, at) => (
            <li key={at} className={cx("wrap-break-word", line.error && "text-destructive")}>
              <span className="text-muted-foreground">{line.at} </span>
              {line.text}
            </li>
          ))}
        </ol>
      )}
    </aside>
  );
}
