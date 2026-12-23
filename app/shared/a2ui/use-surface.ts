import { useEffect, useMemo, useState } from "react";
import type { A2uiAction } from "../a2ui";
import { dropAnswer } from "./use-answer";
import { binding, eventOf, fields, readSurface, resolveValue, setValue, string, validTree, type Fields, type WidgetNode } from "./surface";

/** `sent`: the responses an edit went with, by their action id (also their queue id), while it's unchanged since. */
type Edit = { path: string[]; value: unknown; sent?: readonly string[] };
type Draft = { count: number; values: ReadonlyMap<string, Edit> };
const drafts = new Map<string, Draft>();
const listeners = new Set<() => void>();

/** A widget's response deleted or refused before it went: the edits it sent go, so the widget shows what's saved; later edits stay. */
export function dropSent(id: string) {
  for (const [key, draft] of drafts) {
    if (![...draft.values.values()].some((edit) => edit.sent?.includes(id))) continue;
    const values = new Map<string, Edit>();
    for (const [at, edit] of draft.values) {
      const sent = edit.sent?.filter((each) => each !== id);
      if (!sent || sent.length) values.set(at, { ...edit, sent });
    }
    drafts.set(key, { ...draft, values });
  }
  listeners.forEach((listener) => listener());
  dropAnswer(id);
}

export type WidgetView = {
  nodes: ReadonlyMap<string, WidgetNode>;
  disabled: boolean;
  value: (value: unknown) => unknown;
  change: (property: unknown, value: unknown) => void;
  submit: (node: WidgetNode) => void;
  /** Leaves its form unanswered. */
  skip?: () => void;
  /** It's answered: drawn read-only, with no control on it. */
  record?: boolean;
};

export function useSurface({ surfaceId, messages, draftKey, pending = false, onAction, onSkip, record }: {
  surfaceId: string;
  messages: readonly unknown[];
  draftKey: string;
  pending?: boolean;
  onAction?: (action: A2uiAction) => void;
  onSkip?: () => void;
  /** The id of the answer it's a record of: it shows the edits that went with that one, whatever the agent changed since. */
  record?: string;
}): WidgetView | undefined {
  const surface = useMemo(() => readSurface(surfaceId, messages), [surfaceId, messages]);
  const [draft, setDraft] = useState(() => drafts.get(draftKey));
  useEffect(() => {
    const dropped = () => setDraft(drafts.get(draftKey));
    listeners.add(dropped);
    return () => void listeners.delete(dropped);
  }, [draftKey]);
  const active = useMemo(() => {
    if (record !== undefined) return new Map([...(draft?.values ?? [])].filter(([, edit]) => edit.sent?.includes(record)));
    return draft?.count === messages.length ? draft.values : undefined;
  }, [draft, messages.length, record]);
  const model = useMemo(() => {
    let model = surface?.model;
    for (const edit of active?.values() ?? []) model = setValue(model, edit.path, edit.value);
    return model;
  }, [surface, active]);
  const disabled = pending || !onAction || record !== undefined;
  if (!surface || !validTree(surface, model)) return;
  const value = (property: unknown) => resolveValue(property, model);
  const change = (property: unknown, next: unknown) => {
    const path = binding(property);
    if (disabled || !path?.length) return;
    const values = new Map(active);
    values.set(JSON.stringify(path), { path, value: next });
    keep({ count: messages.length, values });
  };
  const keep = (current: Draft) => {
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
    const id = crypto.randomUUID();
    if (active?.size) keep({ count: messages.length, values: new Map([...active].map(([at, edit]) => [at, { ...edit, sent: [...(edit.sent ?? []), id] }])) });
    onAction?.({ id, name, source: node.id, context });
  };
  return { nodes: surface.nodes, disabled, value, change, submit, skip: onSkip, record: record !== undefined };
}
