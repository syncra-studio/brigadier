import { TooltipIconButton } from "../components/icon-button";
import { TitlebarTips } from "../components/tooltip";
import { ArrowLeft, ArrowRight } from "../icons";
import { canStep, stepHistory, useHistory } from "../shell/history";

/** A dialog's own Back and Forward, the titlebar's look and its trail: through the dialog's pages, then out of it. */
export function Visits() {
  useHistory();
  return (
    <div className="flex shrink-0 items-center gap-0.5">
      <TitlebarTips>
        <TooltipIconButton look="strip" tooltip="Back" disabled={!canStep(-1)} onClick={() => stepHistory(-1)}>
          <ArrowLeft />
        </TooltipIconButton>
        <TooltipIconButton look="strip" tooltip="Forward" disabled={!canStep(1)} onClick={() => stepHistory(1)}>
          <ArrowRight />
        </TooltipIconButton>
      </TitlebarTips>
    </div>
  );
}
