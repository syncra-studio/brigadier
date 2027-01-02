import { useEffect } from "react";

import { Sheet } from "../components/dialog";
import { usePlugins } from "./plugins";
import { sheet } from "./plugins-nav";
import { PluginsPage } from "./plugins-page";

/** Plugins in the main window: one page on a large glass sheet over whatever is open (owner, 12 Dec, 28 Dec). */
export function ExtensionsSheet() {
  const { open } = sheet.use();
  // Going elsewhere (the commander, a notice) leaves the sheet behind, as project settings does.
  useEffect(() => {
    const leave = () => sheet.set({ open: false, detail: null, show: "all", browse: false });
    addEventListener("hashchange", leave);
    return () => removeEventListener("hashchange", leave);
  }, []);
  return (
    <Sheet open={open} onClose={() => sheet.set({ ...sheet.get(), open: false })} title="Plugins">
      <Inside />
    </Sheet>
  );
}

/** Mounted only while it shows, what it reads asked for then. */
const Inside = () => <PluginsPage {...usePlugins()} />;
