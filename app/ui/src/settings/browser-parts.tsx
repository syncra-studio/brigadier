import { store } from "../onboarding/api";
import { openSettingsRoute } from "./shell";

/** Clear browsing data and Import from another browser are dialogs over Settings › Browser, never routes of their own. */
const clearing = store(false);
export const useClearingBrowsingData = clearing.use;
export const setClearingBrowsingData = (open: boolean) => clearing.set(open);

const importing = store(false);
export const useImportingBrowserData = importing.use;
export const setImportingBrowserData = (open: boolean) => importing.set(open);

/** Shows Settings › Browser, with Clear browsing data or Import from another browser open over it. */
export function openBrowserSettings(view?: "clear" | "import"): void {
  openSettingsRoute("browser", undefined, view);
}

/** Which of Settings › Brigadier Vault's dialogs is open over it. */
export type VaultModal = null | "explorer" | "import" | "access";
const vaultModal = store<VaultModal>(null);
export const useVaultModal = vaultModal.use;
export const setVaultModal = (open: VaultModal) => vaultModal.set(open);

/** Shows Settings › Brigadier Vault, with the vault or Import open over it. */
export function openVaultSettings(view?: "explorer" | "import"): void {
  openSettingsRoute("vault", undefined, view);
}
