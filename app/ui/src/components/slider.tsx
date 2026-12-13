import { Slider as BaseSlider } from "@base-ui/react/slider";
import { sliderText, type SliderRange } from "../../../shared/a2ui/slider";

/** `onCommit`: the value where a drag or a key press settles. */
export function Slider({ label, unit, range, disabled, onChange, onCommit }: {
  label: string; unit?: string; range: SliderRange; disabled?: boolean; onChange: (value: number) => void; onCommit?: (value: number) => void;
}) {
  return (
    <BaseSlider.Root {...range} disabled={disabled} onValueChange={onChange} onValueCommitted={(value) => onCommit?.(value as number)}
      className="flex min-w-0 flex-col text-sm data-disabled:opacity-disabled">
      <div className="flex items-baseline justify-between gap-2">
        <BaseSlider.Label>{label}</BaseSlider.Label>
        <span aria-hidden className="shrink-0 text-muted-foreground tabular-nums">{sliderText(range, unit)}</span>
      </div>
      <BaseSlider.Control className="relative flex h-control-md touch-none select-none items-center">
        <BaseSlider.Track className="h-1.5 w-full rounded-capsule bg-fill-hover">
          <BaseSlider.Indicator className="rounded-capsule bg-link" />
          <BaseSlider.Thumb className="size-4 rounded-capsule bg-link focus-within:focus-ring"
            getAriaValueText={() => sliderText(range, unit)} />
        </BaseSlider.Track>
      </BaseSlider.Control>
    </BaseSlider.Root>
  );
}
