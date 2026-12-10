import { useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../components/dialog";
import { ScreenshotDesk } from "./desk";
import { run } from "../onboarding/api";
import { openLink } from "../browser/links";
import { feedback, closeFeedback } from "./state";
export { openFeedback } from "./state";

export function FeedbackDialog() {
  const { open, capture } = feedback.use();
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) closeFeedback();
      }}
    >
      <DialogContent frame="feedback-frame gap-0 p-0" showCloseButton={false}>
        <DialogTitle className="sr-only">Send feedback</DialogTitle>
        <DialogDescription className="sr-only">Mark the screenshot and review the public issue.</DialogDescription>
        {capture && <ScreenshotDesk capture={capture} run={run} onBusy={setBusy} close={closeFeedback} openUrl={openLink} />}
      </DialogContent>
    </Dialog>
  );
}
