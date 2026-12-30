import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { type ComponentProps, type ReactNode, type RefObject, useCallback, useRef, useState } from "react";

import { X } from "../icons";
import { cx } from "./cx";

export const Dialog = BaseDialog.Root;
export function DialogTrigger(props: BaseDialog.Trigger.Props) {
  return <BaseDialog.Trigger data-dialog-trigger {...props} />;
}
export const DialogClose = BaseDialog.Close;

/**
 * Keeps an open dialog's top edge where it first opened, centred in its area (the window, or `area`). A
 * centred card whose content changes after it opens (a preview that arrives, a line that loads) moves
 * both edges at once, a jump; held by its top it only grows or shrinks downward. It moves up only as far
 * as it must to stay in view, and centres again when the window resizes. The edge goes in `data-top`,
 * which theme.css's `dialog-top` reads.
 */
function usePinnedTop(area: HTMLElement | null | undefined) {
  return useCallback(
    (card: HTMLDivElement | null) => {
      if (!card) return;
      const margin = () => parseFloat(getComputedStyle(card).scrollMarginTop) || 0;
      const room = () => (area ?? document.documentElement).clientHeight - card.offsetHeight - margin();
      let top = 0;
      const place = () => {
        card.dataset.top = String(Math.max(margin(), Math.min(top, room())));
      };
      const centre = () => {
        top = Math.round(Math.max(margin(), (room() + margin()) / 2));
        place();
      };
      centre();
      const observer = new ResizeObserver(place);
      observer.observe(card);
      addEventListener("resize", centre);
      return () => {
        observer.disconnect();
        removeEventListener("resize", centre);
      };
    },
    [area],
  );
}

/**
 * Base UI's modal only hides the page from screen readers, so code focusing a field behind it (the composer)
 * would let typing and Enter reach it. While the card is open, focus that lands outside every popup comes back
 * to where it was in the card (a field the user is typing in), else to the card.
 */
function holdFocus(card: HTMLDivElement | null) {
  if (!card) return;
  let last: HTMLElement = card;
  const take = (event: FocusEvent) => {
    if (!(event.target instanceof Element)) return;
    if (card.contains(event.target)) return void (event.target instanceof HTMLElement && (last = event.target));
    // Focus moved inside a focus event doesn't take: moved right after it.
    if (card.hasAttribute("data-open") && !event.target.closest("[data-base-ui-portal]")) queueMicrotask(() => (last.isConnected ? last : card).focus());
  };
  document.addEventListener("focusin", take, true);
  return () => document.removeEventListener("focusin", take, true);
}

/**
 * Reads who has the keyboard as a dialog opens, and answers its `finalFocus` as it goes: back to a field, page or terminal
 * with its caret, or to a button already showing its ring, else to nothing, so Enter never fires a button that was only
 * clicked. (A text field always matches `:focus-visible`.)
 */
function focusBefore(): (card: HTMLElement | null) => HTMLElement | boolean {
  const had = document.activeElement;
  if (!(had instanceof HTMLElement && had.matches(":focus-visible, webview, iframe, [data-own-keys]"))) return () => false;
  const selection = getSelection();
  // A field keeps its own caret; a contenteditable's goes to its start on focus.
  const caret = had.isContentEditable && selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
  // A menu's item goes with its menu: Base UI then finds what opened that.
  const inMenu = had.matches("[data-base-ui-portal] [role^=menuitem]");
  return (card) => {
    const now = document.activeElement;
    // Focus has already gone on, to a chat's composer or the next dialog.
    if (now && now !== document.body && !card?.closest("[data-base-ui-portal]")?.contains(now)) return false;
    if (!had.checkVisibility()) return inMenu;
    // Base UI focuses it in a microtask queued after this one.
    if (caret) queueMicrotask(() => queueMicrotask(() => {
      if (document.activeElement !== had) return;
      selection?.removeAllRanges();
      selection?.addRange(caret);
    }));
    return had;
  };
}

/** Mounted only while the dialog is, so its first render comes before anything in the card takes focus. */
function Popup({ card, finalFocus, ...props }: ComponentProps<typeof BaseDialog.Popup> & { card: RefObject<HTMLElement | null>; finalFocus?: () => boolean }) {
  const [giveBack] = useState(focusBefore);
  return <BaseDialog.Popup {...props} finalFocus={() => finalFocus?.() !== false && giveBack(card.current)} />;
}

/**
 * A large glass sheet over the window, 80% of it (theme.css's sheet-ground), a rail and a page in it (Extensions, a project's settings): DialogContent's
 * `frame`. Its end keeps a strip of its own for the close X, so no page's controls ever sit under or against it.
 */
export const SHEET_FRAME = "project-dialog sheet-ground gap-0 p-0 pe-11";

type DialogContentProps = Omit<BaseDialog.Popup.Props, "className" | "finalFocus"> & {
  className?: string;
  /** Whether focus goes back to where it was as it closes; `false` when the caller has put it somewhere. */
  finalFocus?: () => boolean;
  /** A close button in the top corner. */
  showCloseButton?: boolean;
  /** Where the dialog is placed and centred; the window by default. */
  container?: HTMLElement | null;
  /** Its width, padding and gap, for a card laid out its own way (cx doesn't merge a caller's). */
  frame?: string;
  /** Where its top edge sits (a `top-*` class) instead of centred, for a card that grows as results come (a palette). */
  top?: string;
};

/** A centred glass card over the page, dimmed and blurred. */
export function DialogContent({ className, children, showCloseButton = true, container, frame, top, ...props }: DialogContentProps) {
  const pin = usePinnedTop(container);
  const own = useRef<HTMLDivElement>(null);
  const ref = useCallback(
    (card: HTMLDivElement | null) => {
      own.current = card;
      const unpin = top ? undefined : pin(card);
      const release = holdFocus(card);
      return () => {
        unpin?.();
        release?.();
      };
    },
    [pin, top],
  );
  return (
    <BaseDialog.Portal container={container}>
      {/* Forced for one opened from another (a sheet's), which Base UI leaves undimmed, so it reads as in front. */}
      <BaseDialog.Backdrop
        forceRender
        data-slot="dialog-overlay"
        className="fixed inset-0 isolate z-popup bg-dialog-backdrop backdrop-motion"
      />
      <Popup
        ref={ref}
        card={own}
        data-slot="dialog-content"
        // A caller's own frame beats a plain confirm's small one (theme.css).
        data-frame={frame ? "" : undefined}
        className={cx(
          "fixed start-1/2 z-popup grid w-full grid-cols-1 -translate-x-1/2 text-sm text-foreground glass dialog-card",
          frame ?? "max-w-dialog gap-4 p-5",
          top ?? "dialog-top",
          "outline-none dialog-motion rtl:translate-x-1/2",
          className,
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <BaseDialog.Close
            data-slot="dialog-close"
            aria-label="Close"
            className={cx(
              "absolute end-4 top-4 cursor-pointer rounded-xs opacity-dialog-close transition-all hover:opacity-100 focus-visible:focus-ring",
              "disabled:cursor-not-allowed motion-safe:active:scale-press svg:pointer-events-none svg:shrink-0 svg:size-icon-md",
            )}
          >
            <X />
          </BaseDialog.Close>
        )}
      </Popup>
    </BaseDialog.Portal>
  );
}

export function DialogHeader({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="dialog-header" className={cx("flex flex-col gap-2", className)} {...props} />;
}

export function DialogFooter({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="dialog-footer" className={cx("flex flex-row justify-end gap-2", className)} {...props} />;
}

export function DialogTitle({ className, ...props }: Omit<BaseDialog.Title.Props, "className"> & { className?: string }) {
  return <BaseDialog.Title data-slot="dialog-title" className={cx("font-display text-base leading-none font-medium", className)} {...props} />;
}

export function DialogDescription({ className, ...props }: Omit<BaseDialog.Description.Props, "className"> & { className?: string }) {
  return <BaseDialog.Description data-slot="dialog-description" className={cx("text-sm text-muted-foreground", className)} {...props} />;
}

/**
 * The large glass sheet over whatever is open, Esc and a click outside closing it: Extensions, Pull requests, Notes. A
 * page's (`page`, a route's) keeps its keys, Back and Forward working in it (titlebar's `blocked`). `focus`: where the keyboard goes
 * as it opens and shuts.
 */
export function Sheet({ open, onClose, title, page, focus, children }: { open: boolean; onClose: () => void; title: string; page?: boolean; focus?: Pick<DialogContentProps, "initialFocus" | "finalFocus">; children: ReactNode }) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent frame={SHEET_FRAME} data-sheet data-page={page || undefined} {...focus}>
        <DialogTitle className="sr-only">{title}</DialogTitle>
        {children}
      </DialogContent>
    </Dialog>
  );
}
