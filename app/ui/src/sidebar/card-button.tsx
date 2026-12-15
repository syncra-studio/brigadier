import type { ComponentProps } from "react";

import { cx } from "../components/cx";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";

/** A small icon button with its tip above. */
export function CardButton({ tip, className, ...props }: ComponentProps<"button"> & { tip: string }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<button type="button" aria-label={tip} className={cx("flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-control text-faint-foreground hover:bg-fill hover:text-foreground focus-visible:focus-ring svg:size-icon-sm", className)} {...props} />} />
      <TooltipContent side="top">{tip}</TooltipContent>
    </Tooltip>
  );
}
