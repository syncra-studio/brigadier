// The app pages' filled pictures, on their chips in ⌘K. BarChartFilled is from @openai/apps-sdk-ui 0.2.2 (MIT, see
// THIRD_PARTY_NOTICES.md); it has no filled pull request, plugin or note, so those three are drawn here.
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

export function BarChartFilled(props: IconProps) {
  return (
    <svg width="1em" height="1em" viewBox="0 0 24 24" fill="currentColor" aria-hidden {...props}>
      <path d="M2 10.5C2 9.67157 2.67157 9 3.5 9H5.83C6.65843 9 7.33 9.67157 7.33 10.5V18.5C7.33 19.3284 6.65843 20 5.83 20H3.5C2.67157 20 2 19.3284 2 18.5V10.5Z" />
      <path d="M16.67 8.5C16.67 7.67157 17.3416 7 18.17 7H20.5C21.3284 7 22 7.67157 22 8.5V18.5C22 19.3284 21.3284 20 20.5 20H18.17C17.3416 20 16.67 19.3284 16.67 18.5V8.5Z" />
      <path d="M9.33 4.5C9.33 3.67157 10.0016 3 10.83 3H13.17C13.9984 3 14.67 3.67157 14.67 4.5V19C14.67 19.5523 14.2223 20 13.67 20H10.33C9.77772 20 9.33 19.5523 9.33 19V4.5Z" />
    </svg>
  );
}

export function ClockFilled(props: IconProps) {
  return (
    <svg width="1em" height="1em" viewBox="0 0 24 24" fill="currentColor" aria-hidden {...props}>
      <path fillRule="evenodd" d="M12 22c5.523 0 10-4.477 10-10S17.523 2 12 2 2 6.477 2 12s4.477 10 10 10Zm1-15a1 1 0 1 0-2 0v4.586l-2.207 2.207a1 1 0 1 0 1.414 1.414l2.5-2.5A1 1 0 0 0 13 12V7Z" />
    </svg>
  );
}

export function StickyNoteFilled(props: IconProps) {
  return (
    <svg width="1em" height="1em" viewBox="0 0 24 24" fill="currentColor" aria-hidden {...props}>
      <path d="M6 3h12a3 3 0 0 1 3 3v8h-4a3 3 0 0 0-3 3v4H6a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3Z" />
      <path d="M16 17a1 1 0 0 1 1-1h3.4L16 20.4Z" />
    </svg>
  );
}
