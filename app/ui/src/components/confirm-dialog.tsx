import type { ReactNode, Ref } from "react";

import { Spinner } from "../icons";
import { Button } from "./button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./dialog";

type ConfirmFormProps = {
  title: ReactNode;
  description: ReactNode;
  /** More lines under the description. */
  children?: ReactNode;
  /** The other button's words; "Cancel" by default. */
  cancel?: ReactNode;
  /** The confirm button's words ("Delete", "Stage"). */
  confirm: ReactNode;
  /** A red confirm, for what can't be undone. */
  destructive?: boolean;
  /** While it works: a spinner on the confirm, both buttons off, and the dialog stays. */
  busy?: boolean;
  disabled?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  /** The confirm button, to focus it on open. */
  confirmRef?: Ref<HTMLButtonElement>;
  /** The other button, to focus it on open. */
  cancelRef?: Ref<HTMLButtonElement>;
};

/** A confirm's inside: its title and line centred, then Cancel and the action sharing the width. */
export function ConfirmForm({
  title,
  description,
  children,
  cancel = "Cancel",
  confirm,
  destructive = false,
  busy = false,
  disabled = false,
  onConfirm,
  onCancel,
  confirmRef,
  cancelRef,
}: ConfirmFormProps) {
  return (
    <>
      <DialogHeader className="items-center">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
      {children}
      {/* Marks the card as a confirm's, for its rounder corners; a plain one is small and centred (theme.css). */}
      <DialogFooter data-confirm={children ? "" : "small"} className="*:flex-1">
        <Button ref={cancelRef} variant="outline" disabled={busy} onClick={onCancel}>
          {cancel}
        </Button>
        <Button ref={confirmRef} variant={destructive ? "destructive" : "default"} disabled={busy || disabled} onClick={onConfirm}>
          {busy && <Spinner className="size-icon-xs animate-spin motion-reduce:animate-none" />}
          {confirm}
        </Button>
      </DialogFooter>
    </>
  );
}

/** The frame of a confirm whose line is a paragraph: a dialog's width, so it reads easily. */
export const LONG_CONFIRM = "max-w-dialog gap-4 p-5";

/**
 * Asks before an action: a title, one line, Cancel and the action (red when it can't be undone). With no
 * `title` the box is empty, as while it closes after what it asked about went.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  container,
  frame,
  ...form
}: Omit<ConfirmFormProps, "onCancel" | "title"> & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode | null;
  /** Where the dialog is placed; the window by default. */
  container?: HTMLElement | null;
  /** Its width, padding and gap, as DialogContent's: a wider one for long text. */
  frame?: string;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => !form.busy && onOpenChange(next)}>
      <DialogContent container={container} frame={frame} showCloseButton={false}>
        {title !== null && <ConfirmForm title={title} onCancel={() => onOpenChange(false)} {...form} />}
      </DialogContent>
    </Dialog>
  );
}
