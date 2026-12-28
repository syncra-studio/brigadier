// Settings search, the desktop's (settings/shell.tsx) over the rows the phone's own pages have.
import { Pressable } from "react-native";
import { AT_LIMIT } from "../../../app/shared/accounts";
import { BROWSER_ROWS, COMPUTER_USE_ROWS, CONFIGURATION_WORDS, GENERAL_WORDS, GIT_ROWS, VAULT_ROWS, WINDOWS_COMPUTER_USE_ROWS } from "../../../app/shared/settings";
import { foundIn, searchPages, type SettingsRowCopy } from "../../../app/shared/settings-search";
import { haptic } from "../haptics";
import { isMac } from "../pair/pair";
import { Chevron, Row, Section, st } from "./parts";
import type { At } from "./Settings";

type PageId = Exclude<At["page"], "agent" | "project" | "home" | "unlimited">;

/** Each page's old names and rows. A row the computer doesn't have now still opens its page. */
const ROWS: Record<PageId, () => { formerly?: readonly string[]; rows: readonly SettingsRowCopy[] }> = {
  general: () => ({ formerly: ["Permissions"], rows: [{ label: "Your name", description: "What Brigadier calls you", section: "Thread" }, GENERAL_WORDS.permission, GENERAL_WORDS.chatLayout, GENERAL_WORDS.keepAwake, GENERAL_WORDS.lidClosed] }),
  notifications: () => ({
    formerly: ["Alerts", "Sound"],
    rows: [
      ...[GENERAL_WORDS.notifyFinished, GENERAL_WORDS.needsYou].map((row) => ({ ...row, section: "Alerts" })),
      { label: "Play a sound", section: "Sound" },
      ...(isMac() ? [{ label: "Sound", description: "One of macOS's own, or a sound file of yours", section: "Sound" }] : []),
    ],
  }),
  providers: () => ({ formerly: ["Accounts", "Switching", "Models"], rows: [{ ...AT_LIMIT, section: "Fallback" }] }),
  projects: () => ({ rows: [] }),
  behavior: () => ({ formerly: ["Configuration", "Rules", "Hooks", "Memory"], rows: Object.values(CONFIGURATION_WORDS) }),
  git: () => ({ formerly: ["Commits", "Pull requests", "Branches"], rows: Object.values(GIT_ROWS).map((row) => (row.section === "Git" ? { ...row, section: "Messages" } : row)) }),
  computerUse: () => ({ rows: Object.values(isMac() ? COMPUTER_USE_ROWS : WINDOWS_COMPUTER_USE_ROWS) }),
  browser: () => ({ rows: [BROWSER_ROWS.webLinks, BROWSER_ROWS.localLinks, BROWSER_ROWS.agentBrowser, BROWSER_ROWS.agentTabCleanup] }),
  vault: () => ({ formerly: ["Passwords", "Credentials"], rows: [VAULT_ROWS.use, VAULT_ROWS.agentAccess] }),
};

export const findSettings = <P extends { page: PageId; label: string }>(pages: readonly P[], query: string) => searchPages(pages.map((page) => ({ ...page, ...ROWS[page.page]() })), query);

/** The rows found, each opening its page at that row. */
export function Results({ found, go }: { found: ReturnType<typeof findSettings>; go: (at: At) => void }) {
  return (
    <Section>
      {found.map(({ page, row }) => (
        <Pressable key={`${page.page}:${row?.label ?? ""}`} accessibilityRole="button" onPress={() => (haptic.soft(), go({ page: page.page, row: row?.label }))} style={({ pressed }) => pressed && st.pressed}>
          <Row label={row?.label ?? page.label} line={row ? foundIn(page.label, row) : undefined}>
            <Chevron />
          </Row>
        </Pressable>
      ))}
    </Section>
  );
}
