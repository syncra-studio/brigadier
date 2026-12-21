import { useState } from "react";

import { Button } from "../components/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/dialog";
import { ErrorLine } from "../components/error-line";
import { Segmented } from "../components/segmented";
import { MERGE_METHODS } from "../../../shared/prs";
import { prAct } from "./pr-act";
import type { PullRequest } from "./pull-requests";

const METHODS = MERGE_METHODS;
type Method = (typeof METHODS)[number]["value"];

/** Merge pull request: a method, then the merge, only while GitHub still has the head commit shown [D164, D1077]. */
export function MergeDialog({ pr, open, onOpenChange, onDone }: { pr: PullRequest; open: boolean; onOpenChange: (open: boolean) => void; onDone: () => void }) {
  const [method, setMethod] = useState<Method>("squash");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const merge = () => {
    setBusy(true);
    setError(null);
    prAct("merge", pr, method, "--head", pr.head)
      .then(() => onOpenChange(false), (cause: Error) => setError(cause.message))
      .finally(() => {
        setBusy(false);
        onDone();
      });
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !busy && (onOpenChange(next), setError(null))}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Merge pull request</DialogTitle>
          <DialogDescription>Choose a merge method and confirm.</DialogDescription>
        </DialogHeader>
        <Segmented label="Merge method" fill value={method} options={METHODS} onChange={setMethod} disabled={busy} />
        <p className="text-xs text-muted-foreground">{pr.host || "The host"} will merge only if the displayed head commit still matches.</p>
        <ErrorLine error={error} />
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={busy} onClick={merge}>
            {busy ? "Merging…" : METHODS.find((each) => each.value === method)!.confirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
