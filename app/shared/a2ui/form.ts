import { createContext, useState } from "react";
import { dateTime } from "./date-time";
import { binding, eventOf, fields, string, tree, type WidgetNode } from "./surface";
import type { WidgetView } from "./use-surface";

type FormState = { errors: ReadonlyMap<string, string>; required: ReadonlySet<string>; submit: () => void };
export const FormFields = createContext<FormState | undefined>(undefined);

export const fieldKey = (value: unknown) => JSON.stringify(binding(value));

export function useWidgetForm(node: WidgetNode, view: WidgetView) {
  const [attempted, setAttempted] = useState(false);
  const event = eventOf(node);
  const context = fields(event.context);
  const errors = new Map<string, string>();
  const required = new Set<string>();
  let invalid = false;
  for (const [name, message] of Object.entries(fields(node.required))) {
    const bound = context[name];
    const key = fieldKey(bound);
    if (key !== undefined) required.add(key);
    if (!string(view.value(bound)).trim()) {
      invalid = true;
      if (attempted && key !== undefined) errors.set(key, string(message) || "This field is required.");
    }
  }
  // Its own field says so, at once.
  const outside = tree(view, node.id).some(each => each.component === "DateTimeInput" && dateTime(each, view.value).error);
  const disabled = view.disabled || !string(event.name);
  const submit = () => {
    if (disabled) return;
    setAttempted(true);
    if (!invalid && !outside) view.submit(node);
  };
  return { scope: { errors, required, submit }, disabled, invalid: attempted && invalid };
}
