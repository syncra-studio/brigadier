import { createContext, useContext } from "react";

import { showToast } from "../components/toast";
import { DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from "../components/menu";
import { ask } from "../daemon";
import { DEVICE_TOOL_WORDS as T, PERMISSIONS } from "../../../shared/device-tools";
import { SURFACE } from "./menus";

/** The device a card's menus are for and the chat they're in, so a row of its own (Permissions) can ask Rust about it. */
export const MenuDevice = createContext<{ device: string; chat?: string } | undefined>(undefined);

/**
 * The Device menu's Permissions for the app in front, whichever it is: Rust reads it as the action is sent (an empty
 * app in crates/cli/src/sim/tools.rs), not the one launched last, which the user may have left. Grant, revoke or reset
 * each, answered with what the device reads after (crates/cli/src/sim/control/permission.rs); a Sent answer, one the
 * device doesn't read as done, isn't shown as a success.
 */
export function PermissionsMenu({ ios }: { ios: boolean; app?: string; apps: { id: string; name: string }[] }) {
  const menu = useContext(MenuDevice);
  if (!menu) return null;
  const send = (permission: string, action: string) =>
    ask({ op: "sim_control", device: menu.device, session: menu.chat, control: "permission", value: ["", permission, action] }, (reply) =>
      showToast(String(reply.ok ? reply.text : reply.error), { tone: !reply.ok ? "error" : String(reply.text).startsWith("Done") ? "success" : "neutral" }),
    );
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>{`${T.permissions} · ${T.frontApp}`}</DropdownMenuSubTrigger>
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
