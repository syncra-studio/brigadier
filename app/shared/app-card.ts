/** A tool's own page in the chat (the open MCP Apps standard), as Rust keeps its row (core/src/thread/app.rs). */
export type AppCard = {
  kind: "app";
  /** Its own name in this chat, "a1": where its page is served from and what its calls name. */
  app: string;
  /** The tool's, and its server's. */
  title: string;
  server: string;
  /** Its tool answered and its page is kept. */
  shown?: true;
  /** The start of the result's own words. */
  text?: string;
  /** The page asked for no frame round it. */
  bare?: true;
  failed?: string;
};

/** Whether a page's call waits on the user's yes in this chat. */
export const pageAsks = (session: { approvals?: { action?: string }[] } | null | undefined): boolean => (session?.approvals ?? []).some((each) => each.action === "app");

export const APP_WORDS = {
  opening: (title: string) => `Opening ${title}…`,
  failed: (title: string) => `${title} didn’t work this time.`,
  silent: "The page didn’t open.",
  reconnect: "Reconnect to open this.",
  gone: (server: string) => `${server} is no longer connected.`,
  signIn: (server: string) => `${server} needs you to sign in.`,
  key: (server: string) => `${server} refused this. Check its key, or sign in to it in the agent you added it to.`,
  openSignIn: "Sign in",
  onMac: "Open this chat on your Mac to use it.",
};
