// The page's own menus, drawn by the system on a Mac (app/ui/src/components/native-menu.ts): the page sends a
// menu's rows, the system shows them where the page placed its menu, and the picked row's id goes back. A row
// carries words and marks only, never a role, so the page can't reach the app menu's commands through it.
import { BrowserWindow, ipcMain, Menu, nativeImage, type MenuItemConstructorOptions } from "electron";

type Row = {
  id?: number;
  separator?: true;
  header?: true;
  label?: string;
  sublabel?: string;
  accelerator?: string;
  enabled?: boolean;
  checked?: boolean;
  /** A PNG data URL at twice its size; a `template` one the system tints. */
  icon?: string;
  template?: boolean;
  submenu?: Row[];
};

// A heading row is macOS 14's; before it, a greyed row.
const HEADERS = Number.parseInt(process.getSystemVersion(), 10) >= 14;

let shown: Menu | undefined;

export function servePageMenu(): void {
  ipcMain.handle("menu-popup", (event, rows: Row[], x: number, y: number) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window) return null;
    return new Promise<number | null>((resolve) => {
      let picked: number | null = null;
      const build = (rows: Row[]): MenuItemConstructorOptions[] =>
        rows.map((row) => {
          if (row.separator) return { type: "separator" };
          const item: MenuItemConstructorOptions = { label: row.label ?? "", enabled: row.enabled !== false && !row.header, click: () => void (picked = row.id ?? null) };
          if (row.header && HEADERS) item.type = "header";
          if (row.checked) Object.assign(item, { type: "checkbox", checked: true });
          if (row.sublabel) item.sublabel = row.sublabel;
          // Shown beside the row only: the page's own handlers answer the keys.
          if (row.accelerator) Object.assign(item, { accelerator: row.accelerator, registerAccelerator: false });
          if (row.submenu) item.submenu = build(row.submenu);
          if (row.icon) {
            const icon = nativeImage.createFromBuffer(Buffer.from(row.icon.split(",")[1] ?? "", "base64"), { scaleFactor: 2 });
            icon.setTemplateImage(row.template === true);
            if (!icon.isEmpty()) item.icon = icon;
          }
          return item;
        });
      const menu = Menu.buildFromTemplate(build(rows));
      shown = menu;
      // macOS runs the picked row's click before this.
      menu.popup({ window, x: Math.round(x), y: Math.round(y), callback: () => resolve(picked) });
    });
  });
  // The page shut its menu itself (the row it was for went away).
  ipcMain.on("menu-close", () => shown?.closePopup());
}
