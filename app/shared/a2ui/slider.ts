export type SliderRange = { min: number; max: number; step: number; value: number };

export function sliderValues(value: unknown, min: unknown, max: unknown, step: unknown): SliderRange | undefined {
  const number = (n: unknown, otherwise: number) => typeof n === "number" && Number.isFinite(n) ? n : otherwise;
  const minimum = number(min, 0);
  const maximum = number(max, 100);
  const span = maximum - minimum;
  if (!Number.isFinite(span) || span <= 0) return;
  const increment = number(step, 1);
  return { min: minimum, max: maximum, step: increment > 0 ? Math.min(span, increment) : Math.min(span, 1), value: Math.max(minimum, Math.min(maximum, number(value, minimum))) };
}

function decimals(value: number) {
  const [mantissa, exponent = "0"] = String(value).split("e");
  return (mantissa?.split(".")[1]?.length ?? 0) - Number(exponent);
}

/** Expo's native control reports float32 values. Keep drafts on the configured decimal steps. */
export function snapSlider({ min, max, step, value }: SliderRange, next: number) {
  if (!Number.isFinite(next)) return value;
  if (next <= Math.fround(min)) return min;
  if (next >= Math.fround(max)) return max;
  const snapped = min + Math.round((next - min) / step) * step;
  const places = Math.max(0, decimals(min), decimals(step));
  const rounded = places <= 100 ? Number(snapped.toFixed(places)) : snapped;
  return Math.max(min, Math.min(max, rounded));
}

/** The value both apps show and read out: on its steps, its unit after it ("40%", "5 km"). */
export function sliderText(range: SliderRange, given = "") {
  const value = snapSlider(range, range.value);
  const unit = given.trim();
  return !unit ? String(value) : unit === "%" ? `${value}%` : `${value} ${unit}`;
}

/** One stop up or down, as a slider's own arrows go: the ends are stops too, though the range isn't a whole number of steps. */
export function stepSlider(range: SliderRange, by: 1 | -1) {
  const { min, max, step, value } = range;
  const at = (snapSlider(range, value) - min) / step;
  const stop = by > 0 ? Math.floor(at + 1e-9) + 1 : Math.ceil(at - 1e-9) - 1;
  return snapSlider(range, Math.max(min, Math.min(max, min + stop * step)));
}
