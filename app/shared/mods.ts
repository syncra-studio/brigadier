// Settings › Capabilities › Integrations as Rust's `mods` gives it, shared by both apps.

import type { Scope } from "./plugins";

export type ModStatus = "missing" | "downloading" | "ready" | "failed" | "off";

export type ModItem = {
  id: string;
  name: string;
  version: string;
  tier: "first_party" | "external";
  line: string;
  about: string;
  maker: string;
  installed: boolean;
  on: boolean;
  scope: Scope;
  /** App-wide integrations (like Voice) don't scope per project. */
  global?: boolean;
  status: ModStatus;
  done?: number;
  size?: number;
  error?: string | null;
  disk_bytes?: number;
  path?: string | null;
  skills?: string[];
  verb?: string | null;
  mcp?: { name: string; detail: string } | null;
  source?: string | null;
};

export type ModsPageData = {
  catalog: ModItem[];
  installed: ModItem[];
  projects: { id: string; name: string }[];
};

export function modSizeText(bytes?: number): string | null {
  if (!bytes || bytes <= 0) return null;
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(1)} GB`;
  if (bytes >= 1_000_000) return `${Math.round(bytes / 1_000_000)} MB`;
  if (bytes >= 1_000) return `${Math.round(bytes / 1_000)} KB`;
  return `${bytes} B`;
}
