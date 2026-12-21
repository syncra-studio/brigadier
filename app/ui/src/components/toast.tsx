import { Toast } from "@base-ui/react/toast";

import { CheckCircle, InfoCircle, Warning, X } from "../icons";
import { cx } from "./cx";

/** How long a toast stays when nobody hovers or focuses it. */
const DURATION_MS = 4000;

type Tone = "neutral" | "success" | "error";
type ToastAction = { label: string; run: () => void };

/** The app's toasts, shown by the Toaster; `showToast` adds one from anywhere. */
export const toastManager = Toast.createToastManager();

/** An error's Report: Send feedback, the error attached. Loaded when asked, as feedback's own toasts come from here. */
const report = (text: string): ToastAction => ({ label: "Report", run: () => void import("../feedback/state").then((feedback) => feedback.openFeedback(text)) });

/**
 * Shows a short message ("Changes reverted", "Archived chat"), with buttons for what can follow it; `stays` until dismissed. One `id` shows once: a new one replaces it in place.
 * An error ends with Report, unless `report` is false.
 */
export function showToast(text: string, { tone = "neutral", actions = [], stays = false, id, report: reports = true }: { tone?: Tone; actions?: ToastAction[]; stays?: boolean; id?: string; report?: boolean } = {}) {
  const all = tone === "error" && reports ? [...actions, report(text)] : actions;
  return toastManager.add({ id, title: text, type: tone, data: { actions: all }, ...(stays && { timeout: 0 }) });
}

const ICONS = { success: CheckCircle, error: Warning, neutral: InfoCircle };

function ToastList() {
  const { toasts, close } = Toast.useToastManager();
  return toasts.map((toast) => {
    const tone = (toast.type ?? "neutral") as Tone;
    const Icon = ICONS[tone];
    const actions: ToastAction[] = toast.data?.actions ?? [];
    return (
      <Toast.Root
        key={toast.id}
        toast={toast}
        // Base UI's default is "dialog", which every "is a dialog open?" check would take this for, ⌘Z's Undo included.
        role="group"
        swipeDirection="up"
        data-slot="toast"
        className={cx(
          // A capsule for one line; a long error wraps inside the same rounded box.
          "flex min-h-control-md max-w-toast items-center gap-2 rounded-tooltip border bg-popover py-1 ps-3 pe-1.5 text-sm",
          "toast-motion motion-reduce:transition-none",
          tone === "success" && "border-success-border text-success",
          tone === "error" && "border-destructive-border text-destructive",
          tone === "neutral" && "border-border text-foreground",
        )}
      >
        <Icon aria-hidden className={cx("size-icon-sm shrink-0", tone === "neutral" && "text-muted-foreground")} />
        {/* A long path wraps anywhere, so it never runs under the buttons beside it; a long message scrolls, so they stay in view. */}
        <Toast.Title className="max-h-60 min-w-0 overflow-y-auto whitespace-pre-wrap wrap-anywhere" />
        {actions.map((action) => (
          <Toast.Action
            key={action.label}
            onClick={() => {
              action.run();
              close(toast.id);
            }}
            className="ms-1 shrink-0 cursor-pointer whitespace-nowrap font-medium text-foreground transition-colors hover:text-action-hover focus-visible:focus-ring"
          >
            {action.label}
          </Toast.Action>
        ))}
        <Toast.Close
          aria-label="Dismiss"
          className={cx(
            "flex size-control-xs shrink-0 cursor-pointer items-center justify-center rounded-capsule opacity-toast-close transition-all",
            "hover:bg-fill-hover hover:opacity-100 focus-visible:focus-ring motion-safe:active:scale-press",
          )}
        >
          <X className="size-icon-xs" />
        </Toast.Close>
      </Toast.Root>
    );
  });
}

/**
 * Where toasts show, stacked and centred over the window, any dialog too: place it with `className`.
 */
export function Toaster({ className, manager = toastManager }: { className?: string; manager?: typeof toastManager }) {
  return (
    // No limit: the old stack showed every toast, and Base UI makes the ones over its limit inert.
    <Toast.Provider toastManager={manager} timeout={DURATION_MS} limit={Infinity}>
      {/* Over an open dialog too, outside #root's own layer: what it changes says so, with its Undo, here. */}
      <Toast.Portal data-toasts>
        <Toast.Viewport
          className={cx(
            "pointer-events-none absolute inset-x-0 z-60 flex flex-col items-center gap-2 outline-none *:pointer-events-auto",
            className,
          )}
        >
          <ToastList />
        </Toast.Viewport>
      </Toast.Portal>
    </Toast.Provider>
  );
}
