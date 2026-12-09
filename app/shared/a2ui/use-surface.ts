import { useMemo, useState } from "react";
import type { A2uiAction } from "../a2ui";
import { binding, eventOf, fields, readSurface, resolveValue, setValue, string, validTree, type Fields, type WidgetNode } from "./surface";

type Draft = { count: number; values: ReadonlyMap<string, { path: string[]; value: unknown }> };
const drafts = new Map<string, Draft>();

export type WidgetView = {
  nodes: ReadonlyMap<string, WidgetNode>;
  disabled: boolean;
  value: (value: unknown) => unknown;
  change: (property: unknown, value: unknown) => void;
  submit: (node: WidgetNode) => void;
};

export function useSurface({ surfaceId, messages, draftKey, pending, onAction }: {
  surfaceId: string;
  messages: readonly unknown[];
  draftKey: string;
  pending: boolean;
  onAction?: (action: A2uiAction) => void;
}): WidgetView | undefined {
  const surface = useMemo(() => readSurface(surfaceId, messages), [surfaceId, messages]);
  const [draft, setDraft] = useState(() => drafts.get(draftKey));
  const active = draft?.count === messages.length ? draft.values : undefined;
  const model = useMemo(() => {
    let model = surface?.model;
    for (const edit of active?.values() ?? []) model = setValue(model, edit.path, edit.value);
    return model;
  }, [surface, active]);
  const disabled = pending || !onAction;
  if (!surface || !validTree(surface, model)) return;
  const value = (property: unknown) => resolveValue(property, model);
  const change = (property: unknown, next: unknown) => {
    const path = binding(property);
    if (disabled || !path?.length) return;
    const values = new Map(active);
    values.set(JSON.stringify(path), { path, value: next });
    const current = { count: messages.length, values };
    drafts.delete(draftKey);
    drafts.set(draftKey, current);
    if (drafts.size > 64) drafts.delete(drafts.keys().next().value!);
    setDraft(current);
  };
  const submit = (node: WidgetNode) => {
    const event = eventOf(node);
    const name = string(event.name);
    if (disabled || !name) return;
    const context: Fields = Object.fromEntries(Object.entries(fields(event.context)).map(([key, property]) => [key, value(property)]));
    onAction?.({ id: crypto.randomUUID(), name, source: node.id, context });
  };
  return { nodes: surface.nodes, disabled, value, change, submit };
}
