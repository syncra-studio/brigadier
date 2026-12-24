// Where a waiting step's button leads: a page, a system pane, or one of the app's own dialogs over the chat. Never Settings.
import { lazy, Suspense } from "react";

import type { OfferStep } from "../../../shared/offer";
import { openLink } from "../browser/links";
import { openExtensionsSheet } from "../settings/plugins-nav";

const BrowserImport = lazy(() => import("../settings/browser-import").then((page) => ({ default: page.BrowserImportPickerDialog })));
const Connections = lazy(() => import("../settings/connections").then((page) => ({ default: page.ConnectionsPage })));

/** The dialogs a step may name, with `extension:<id>` for that extension's page. */
const DIALOGS = ["browser-import", "phone"] as const;
export type OfferDialog = (typeof DIALOGS)[number];

/** Opens it; gives back the dialog the card itself has to show. */
export function openStep({ kind, target }: NonNullable<OfferStep["open"]>, session: string): OfferDialog | null {
  if (kind === "url") openLink(target, { session: session || undefined });
  else if (kind === "system") openSystem(target);
  else if (target.startsWith("extension:")) openExtensionsSheet(`plugins/${encodeURIComponent(`mod:${target.slice("extension:".length)}`)}`);
  else return DIALOGS.find((name) => name === target) ?? null;
  return null;
}

function openSystem(pane: string): void {
  if (pane === "accessibility" || pane === "screenRecording") window.brigadier?.openPrivacySettings(pane);
  else if (pane === "notifications") window.brigadier?.openNotificationSettings();
  else if (pane === "microphone" || pane === "camera") void window.brigadierShell?.openPermissionSettings(pane);
}

export function StepDialog({ name, onClose }: { name: OfferDialog | null; onClose: () => void }) {
  return (
    <Suspense>
      {name === "browser-import" && <BrowserImport open onOpenChange={(open) => !open && onClose()} />}
      {name === "phone" && <Connections onPaired={onClose} />}
    </Suspense>
  );
}
