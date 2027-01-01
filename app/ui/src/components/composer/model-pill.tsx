import { useEffect, useRef } from "react";

import { matches } from "../../shortcuts";
import { ComposerPill } from "./composer";
import { EffortMenu } from "./effort-menu";
import { named } from "./model-keys";
import { ModelPicker, type PickerProps } from "./model-picker";

/**
 * The model pill in the composer's footer: mark and model, no chevron [D84], and the effort's own menu beside it. It or ⌘.
 * opens and closes the menu over it, as does `asked` going up; the keyboard then goes back to the field.
 */
export function ModelPill({ disabled, asked, ...picker }: Omit<PickerProps, "accountPicker"> & { disabled?: boolean; asked?: number }) {
  const box = useRef<HTMLSpanElement>(null);
  // Its mark shows the agent; the name is for a screen reader, and the login is in the menu [D127, D129]; it's switched in the usage ring.
  const context = picker.groups.find((each) => each.provider === picker.value.provider)?.label ?? picker.value.provider;
  const label = `${context}, ${picker.value.model ? `Model: ${named(picker.groups, picker.value.provider, picker.value.model)}` : "Choose model"}`;
  useEffect(() => {
    const press = (event: KeyboardEvent) => {
      const pill = box.current?.querySelector("button");
      // Only the composer on screen; offline or loading it doesn't open.
      if (!matches(event, "model") || !pill?.checkVisibility() || pill.disabled || pill.closest("[inert], [data-rest]")) return;
      event.preventDefault();
      pill.click();
    };
    window.addEventListener("keydown", press);
    return () => window.removeEventListener("keydown", press);
  }, []);
  return (
    <span ref={box} className="contents">
      <ModelPicker
        {...picker}
        disabled={disabled}
        asked={asked}
        providerNames
        apart
        side="bottom"
        align="end"
        finalFocus={() => box.current?.closest("[data-slot=composer]")?.querySelector<HTMLElement>("[contenteditable=true]") ?? true}
        trigger={({ children, ...props }) => (
          <ComposerPill {...props} shrinks className="max-w-80 min-w-6.5! [&_svg]:shrink-0" aria-label={label} title={label} data-slot="model-picker-trigger">
            {children}
          </ComposerPill>
        )}
      />
      <EffortMenu groups={picker.groups} value={picker.value} onChange={picker.onChange} disabled={disabled} />
    </span>
  );
}
