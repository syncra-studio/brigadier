import { Slider as BaseSlider } from "@base-ui/react/slider";
import { cx } from "./cx";
import { sliderText, type SliderRange } from "../../../shared/a2ui/slider";

/** `onCommit`: the value where a drag or a key press settles. `wave`: drawn as a squiggle with a tall thumb, as Arc's. `row`: its track beside its label, as a form's rows are. */
export function Slider({ label, unit, range, disabled, wave, row, onChange, onCommit }: {
  label: string; unit?: string; range: SliderRange; disabled?: boolean; wave?: boolean; row?: boolean; onChange: (value: number) => void; onCommit?: (value: number) => void;
}) {
  return (
    <BaseSlider.Root {...range} disabled={disabled} onValueChange={onChange} onValueCommitted={(value) => onCommit?.(value as number)}
      className={cx("flex min-w-0 text-sm data-disabled:opacity-disabled", row ? "items-center gap-3" : "flex-col")}>
      <div className={cx("flex items-baseline justify-between gap-2", row && "min-w-0 flex-1")}>
        <BaseSlider.Label>{label}</BaseSlider.Label>
        <span aria-hidden className="shrink-0 text-muted-foreground tabular-nums">{sliderText(range, unit)}</span>
      </div>
      <BaseSlider.Control className={cx("relative flex h-control-md touch-none select-none items-center", row && "w-36 shrink-0")}>
        <BaseSlider.Track className={cx("w-full", wave ? "h-3" : "h-1.5 rounded-capsule bg-fill-hover")}>
          {wave && <span aria-hidden className="slider-wave absolute inset-0 bg-fill-hover" />}
          <BaseSlider.Indicator className={wave ? "slider-wave bg-muted-foreground" : "rounded-capsule bg-link"} />
          <BaseSlider.Thumb className={cx("rounded-capsule focus-within:focus-ring", wave ? "h-5 w-1.5 bg-foreground shadow-overlay" : "size-4 bg-link")}
            getAriaValueText={() => sliderText(range, unit)} />
        </BaseSlider.Track>
      </BaseSlider.Control>
    </BaseSlider.Root>
  );
}
