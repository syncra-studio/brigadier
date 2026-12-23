import catalog from "./catalog.json";

export type Fields = Record<string, unknown>;
export type WidgetNode = Fields & { id: string; component: string };
type Surface = { nodes: ReadonlyMap<string, WidgetNode>; model: unknown };

export function fields(value: unknown): Fields {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Fields : {};
}
export const string = (value: unknown, fallback = "") => typeof value === "string" ? value : fallback;
export const records = (value: unknown) => Array.isArray(value) ? value.slice(0, 128).map(fields) : [];
export const ids = (value: unknown) => Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
export const scalar = (value: unknown) => typeof value === "number" || typeof value === "boolean" ? String(value) : string(value);

function pointer(path: string): string[] | undefined {
  if (path === "" || path === "/") return [];
  if (!path.startsWith("/") || path.length > 2048) return;
  const parts = path.slice(1).split("/").map(part => part.replaceAll("~1", "/").replaceAll("~0", "~"));
  return parts.length > 32 || parts.some(part => ["__proto__", "prototype", "constructor"].includes(part)) ? undefined : parts;
}

function index(part: string, length: number) {
  const at = Number(part);
  return Number.isSafeInteger(at) && at >= 0 && at <= length && String(at) === part ? at : -1;
}

function lookup(model: unknown, parts: readonly string[]) {
  let value = model;
  for (const part of parts) {
    if (Array.isArray(value)) {
      value = value[index(part, value.length)];
    } else {
      const object = fields(value);
      value = Object.hasOwn(object, part) ? object[part] : undefined;
    }
  }
  return value;
}

export function setValue(model: unknown, parts: readonly string[], value: unknown): unknown {
  if (!parts.length) return value;
  const [key, ...rest] = parts;
  if (Array.isArray(model)) {
    const at = index(key!, model.length);
    if (at < 0) return model;
    const next = model.slice();
    if (!rest.length && value === null) next.splice(at, 1);
    else next[at] = setValue(next[at], rest, value);
    return next;
  }
  const next = { ...fields(model) };
  if (!rest.length && value === null) delete next[key!];
  else next[key!] = setValue(next[key!], rest, value);
  return next;
}

export function binding(value: unknown) {
  const path = fields(value)["@path"];
  return typeof path === "string" ? pointer(path) : undefined;
}

export const eventOf = (node: WidgetNode) => {
  const action = node.component === "Form" ? node.onSubmit : node.component === "Callout" ? node.onAction : node.onClick ?? node.action;
  return fields(fields(action).event);
};

export function resolveValue(value: unknown, model: unknown) {
  const path = binding(value);
  return path ? lookup(model, path) : value;
}

export function childIds(node: WidgetNode, resolve: (value: unknown) => unknown) {
  const value = (key: string) => resolve(node[key]);
  switch (node.component) {
    case "Column":
    case "Row":
    case "Grid":
    case "Card":
    case "Section":
    case "Form":
      return ids(value("children"));
    case "Accordion":
      return records(value("items")).map(item => string(item.child)).filter(Boolean);
    case "Tabs":
      return records(value("tabs")).map(item => string(item.child)).filter(Boolean);
    default:
      return [];
  }
}

/** A node and all it holds, in reading order. Only of a `validTree`. */
export function tree({ nodes, value }: { nodes: ReadonlyMap<string, WidgetNode>; value: (value: unknown) => unknown }, id = "root"): WidgetNode[] {
  const node = nodes.get(id);
  return node ? [node, ...childIds(node, value).flatMap(child => tree({ nodes, value }, child))] : [];
}

/** Whether pressing `source` sends what `input` holds. */
export function sends(source: WidgetNode, input: WidgetNode) {
  const path = binding(input.value);
  return path !== undefined && Object.values(fields(eventOf(source).context)).some(value => binding(value)?.every((part, at) => path[at] === part));
}

/** Interpret the Rust-owned surface snapshot for display. A missing, cyclic or oversized tree waits for a valid update. */
export function readSurface(surfaceId: string, messages: readonly unknown[]): Surface | undefined {
  const nodes = new Map<string, WidgetNode>();
  let model: unknown = {};
  let live = false;
  for (const raw of messages) {
    const message = fields(raw);
    if (message.version !== "1.0") return;
    const create = fields(message.createSurface);
    if (create.surfaceId === surfaceId && create.catalogId === catalog.catalogId) {
      live = true;
      model = create.dataModel ?? {};
    }
    const components = fields(message.updateComponents);
    if (live) {
      for (const record of [create, components]) {
        if (record.surfaceId !== surfaceId) continue;
        for (const node of records(record.components)) {
          if (typeof node.id !== "string" || typeof node.component !== "string" || !Object.hasOwn(catalog.components, node.component)) return;
          nodes.set(node.id, node as WidgetNode);
        }
      }
      const update = fields(message.updateDataModel);
      if (update.surfaceId === surfaceId) {
        const path = pointer(string(update.path));
        if (path) model = setValue(model, path, update.value);
      }
    }
    if (fields(message.deleteSurface).surfaceId === surfaceId) live = false;
  }
  return live ? { nodes, model } : undefined;
}

export function validTree(surface: Surface, model: unknown) {
  const parents = new Set<string>();
  let remaining = 256;
  function visit(id: string, inForm = false): boolean {
    const node = surface.nodes.get(id);
    if (!node || parents.size >= 24 || parents.has(id) || --remaining < 0) return false;
    const form = node.component === "Form";
    if (form && inForm) return false;
    parents.add(id);
    const valid = childIds(node, value => resolveValue(value, model)).every(child => visit(child, inForm || form));
    parents.delete(id);
    return valid;
  }
  return visit("root");
}

export function options(value: unknown) {
  const seen = new Set<string>();
  return records(value).flatMap(row => {
    const key = string(row.value);
    if (!key || seen.has(key)) return [];
    seen.add(key);
    return [{ value: key, label: string(row.label, key) }];
  });
}

/** Widgets only navigate to explicit HTTPS destinations, using the clients' chat link handling. */
export function httpsHref(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^https:\/\//i.test(value)) return;
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password) return url.href;
  } catch {
    return;
  }
}

export function attachmentId(value: unknown): string | undefined {
  return typeof value === "string" && /^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/.test(value) ? value : undefined;
}

type CalloutTone = "info" | "success" | "warning" | "error";
export const calloutTone = (value: unknown): CalloutTone =>
  value === "success" || value === "warning" || value === "error" ? value : "info";
