import { Slider as BaseSlider } from "@base-ui/react/slider";
import type { SliderRange } from "../../../shared/a2ui/slider";

export function Slider({ label, unit, range, disabled, onChange }: {
  label: string; unit?: string; range: SliderRange; disabled?: boolean; onChange: (value: number) => void;
}) {
  return (
    <BaseSlider.Root {...range} disabled={disabled} onValueChange={onChange}
      className="flex min-w-0 flex-col text-sm data-disabled:opacity-disabled">
      <div className="flex items-baseline justify-between gap-2">
        <BaseSlider.Label>{label}</BaseSlider.Label>
        <span aria-hidden className="shrink-0 text-muted-foreground tabular-nums">{unit ? `${range.value} ${unit}` : range.value}</span>
      </div>
      <BaseSlider.Control className="relative flex h-control-md touch-none select-none items-center">
        <BaseSlider.Track className="h-1.5 w-full rounded-capsule bg-fill-hover">
          <BaseSlider.Indicator className="rounded-capsule bg-link" />
          <BaseSlider.Thumb className="size-4 rounded-capsule bg-link focus-within:focus-ring"
            getAriaValueText={unit ? (formatted) => `${formatted} ${unit}` : undefined} />
        </BaseSlider.Track>
      </BaseSlider.Control>
    </BaseSlider.Root>
  );
}
