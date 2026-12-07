/** Words for a device view's developer tools: a drop on it, its logs, an app's permissions, the inspector. */
export const DEVICE_TOOL_WORDS = {
  dropHere: (ios: boolean) => (ios ? "Drop an .app to install and start it, or a file to add it" : "Drop an .apk to install and start it, or a file to add it"),
  installing: (name: string) => `Installing ${name}…`,
  adding: (name: string) => `Adding ${name}…`,
  // Said over the tool's own words, which tell an install that went from a start that didn't.
  dropFailed: (name: string) => `Dropping ${name} didn't finish`,
  dismiss: "Dismiss",
  showLogs: "Show logs",
  hideLogs: "Hide logs",
  permissions: "Permissions",
  frontApp: "the app in front",
  grant: "Grant",
  revoke: "Revoke",
  reset: "Reset, so it asks again",
};

/** The permissions a view's menu offers, by platform: `brigadier sim permission`'s names. */
export const PERMISSIONS: Record<"ios" | "android", [string, string][]> = {
  ios: [
    ["location", "Location"],
    ["photos", "Photos"],
    ["contacts", "Contacts"],
    ["calendar", "Calendar"],
    ["microphone", "Microphone"],
    ["motion", "Motion"],
    ["reminders", "Reminders"],
  ],
  android: [
    ["camera", "Camera"],
    ["microphone", "Microphone"],
    ["location", "Location"],
    ["contacts", "Contacts"],
    ["notifications", "Notifications"],
    ["photos", "Photos"],
  ],
};
