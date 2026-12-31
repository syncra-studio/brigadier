// Filled pictures @openai/apps-sdk-ui doesn't have, so they are drawn here: Extensions', on its chip in ⌘K, and a pull request's.
import type { IconProps } from ".";

export function PullRequestFilled(props: IconProps) {
  return (
    <svg width="1em" height="1em" viewBox="0 0 24 24" fill="currentColor" aria-hidden {...props}>
      <circle cx="6" cy="5.5" r="2.8" />
      <circle cx="6" cy="18.5" r="2.8" />
      <circle cx="18" cy="18.5" r="2.8" />
      <path d="M6 8v8M18 16V9.5a3 3 0 0 0-3-3h-3" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
    </svg>
  );
}

export function PluginFilled(props: IconProps) {
  return (
    <svg width="1em" height="1em" viewBox="0 0 24 24" fill="currentColor" aria-hidden {...props}>
      <path d="M15.465 19a3.501 3.501 0 0 1-6.93 0H6a3 3 0 0 1-3-3v-2.5a1 1 0 0 1 1-1h.5a1.5 1.5 0 0 0 0-3H4a1 1 0 0 1-1-1V6a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3h-2.535Z" />
    </svg>
  );
}
