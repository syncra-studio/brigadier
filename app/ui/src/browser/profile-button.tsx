import { useState } from "react";

import { TooltipIconButton } from "../components/icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger } from "../components/menu";
import { Check } from "../icons";
import { ProfileDialog } from "../settings/browser-profile-dialogs";
import { openBrowserSettings } from "../settings/browser-parts";
import { openSettings } from "../settings/shell";
import { isHome, type Tab } from "../shell/tab-store";
import { keysOf } from "../shortcuts";
import { ProfileDisc } from "./profile-mark";
import { known, switchProfile, useDefaultProfile, useProfiles, useSessionProfile } from "./profiles";
import { useDriverName } from "./tab-icon";

/** A profile's key in the menu: ⌥⌘1 to ⌥⌘9. */
const profileKeyLabel = (index: number) => keysOf("switch-profile")[0]!.replace("1–9", String(index + 1));

type Picks = { onPick: (profile: string) => void; /** Before the menu opens Settings, on its import or its profiles. */ onBeforeSettings?: (to: "import" | "manage") => void };

/** The toolbar's profile button and its menu: which profile the tab is on, and the others to switch it to. */
export function ProfileButton({ owner, tab }: { owner: string; tab: Tab }) {
  const session = useSessionProfile(owner);
  const driver = useDriverName(tab.driver);
  return (
    <ProfileMenuButton
      profileId={known(tab.profile) ?? session}
      title={(name) => (driver ? `${driver} is working in ${name}` : "Profile for this tab")}
      hint={
        driver
          ? `It uses this profile's sign-ins. Picking another profile reopens this tab there, and ${driver}'s next tabs follow.`
          : `The tab reopens in the profile you pick. ${isHome(owner) ? "" : "New tabs in this chat follow it. "}Other tabs stay as they are.`
      }
      onPick={(profile) => void switchProfile(owner, profile)}
    />
  );
}

/** Peek's: the profile its page is on; a pick is kept for its `site`. */
export function PeekProfileButton({ site, ...rest }: { profileId: string; site: string | null } & Picks) {
  return (
    <ProfileMenuButton
      {...rest}
      title={() => `Profile for ${site ?? "Peek"}`}
      hint={site ? `Peek reopens in the profile you pick and remembers it for ${site}.` : "Peek reopens in the profile you pick."}
    />
  );
}

function ProfileMenuButton({ profileId, title, hint, onPick, onBeforeSettings }: { profileId: string; title: (name: string) => string; hint: string } & Picks) {
  const profiles = useProfiles();
  const fallback = useDefaultProfile();
  const current = profiles.find((each) => each.id === profileId) ?? fallback;
  const [creating, setCreating] = useState(false);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <TooltipIconButton
              tooltip={`Profile: ${current.name}`}
              size="icon-md"
              data-slot="browser-profile-button"
              className="shrink-0 rounded-capsule! data-popup-open:bg-fill"
            />
          }
        >
          <ProfileDisc profile={current} size="lg" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" data-slot="browser-profiles" className="w-browser-profiles">
          <div className="flex flex-col gap-0.5 px-2 pt-1.5 pb-2">
            <span className="text-label font-medium">{title(current.name)}</span>
            <span className="text-xs text-muted-foreground">{hint}</span>
          </div>
          <DropdownMenuSeparator />
          {profiles.map((profile, index) => (
            <DropdownMenuItem key={profile.id} className="h-browser-menu-item" onClick={() => onPick(profile.id)}>
              <ProfileDisc profile={profile} />
              <span className="min-w-0 flex-1 truncate">{profile.name}</span>
              {profile.id === fallback.id && <span className="text-xs text-muted-foreground">Default</span>}
              {profile.id === current.id ? <Check className="size-icon-md" /> : index < 9 && <DropdownMenuShortcut>{profileKeyLabel(index)}</DropdownMenuShortcut>}
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem className="h-browser-menu-item" onClick={() => setCreating(true)}>
            New profile…
          </DropdownMenuItem>
          <DropdownMenuItem className="h-browser-menu-item" onClick={() => (onBeforeSettings?.("import"), openBrowserSettings("import"))}>
            Import from another browser…
          </DropdownMenuItem>
          <DropdownMenuItem className="h-browser-menu-item" onClick={() => (onBeforeSettings?.("manage"), openSettings("browser"))}>
            Manage profiles
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ProfileDialog open={creating} onOpenChange={setCreating} onCreated={onPick} />
    </>
  );
}
