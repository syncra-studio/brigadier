import { createContext, useContext } from "react";

import { showToast } from "../components/toast";
import { DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from "../components/menu";
import { ask } from "../daemon";
import { DEVICE_TOOL_WORDS as T, PERMISSIONS } from "../../../shared/device-tools";
import { useViews } from "./views";
import { SURFACE } from "./menus";

/** The device a card's menus are for, so a row of its own (Permissions) can ask Rust about it. */
export const MenuDevice = createContext<string | undefined>(undefined);

/**
 * The Device menu's Permissions for the app in front (the one launched last, whose logs follow): grant, revoke or reset
 * each, answered with what the device reads after (crates/cli/src/sim/control/permission.rs).
 */
export function PermissionsMenu({ ios, app, apps }: { ios: boolean; app?: string; apps: { id: string; name: string }[] }) {
  const device = useContext(MenuDevice);
  const { project } = useViews();
  const name = apps.find((each) => each.id === app)?.name ?? app;
  if (!device || !app) return <DropdownMenuItem disabled>{`${T.permissions} · ${T.noApp}`}</DropdownMenuItem>;
  const send = (permission: string, action: string) =>
    ask({ op: "sim_control", project, device, control: "permission", value: [app, permission, action] }, (reply) =>
      showToast(String(reply.ok ? reply.text : reply.error), { tone: reply.ok ? "success" : "error" }),
    );
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>{`${T.permissions} · ${name}`}</DropdownMenuSubTrigger>
      <DropdownMenuSubContent className={SURFACE}>
        {PERMISSIONS[ios ? "ios" : "android"].map(([id, label]) => (
          <DropdownMenuSub key={id}>
            <DropdownMenuSubTrigger>{label}</DropdownMenuSubTrigger>
            <DropdownMenuSubContent className={SURFACE}>
              <DropdownMenuItem onClick={() => send(id, "grant")}>{T.grant}</DropdownMenuItem>
              <DropdownMenuItem onClick={() => send(id, "revoke")}>{T.revoke}</DropdownMenuItem>
              <DropdownMenuItem onClick={() => send(id, "reset")}>{T.reset}</DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        ))}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}
