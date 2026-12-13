// The sidebar pins' filled pictures. BarChartFilled and GlobeFilled are from @openai/apps-sdk-ui 0.2.2 (MIT, see
// THIRD_PARTY_NOTICES.md); it has no filled house, pull request, plugin or note, so those four are drawn here.
import type { IconProps } from ".";

export function HouseFilled(props: IconProps) {
  return (
    <svg width="1em" height="1em" viewBox="0 0 24 24" fill="currentColor" aria-hidden {...props}>
      <path d="M3.5 11.3 12 3.8l8.5 7.5v8.2A1.5 1.5 0 0 1 19 21h-4.2v-5.8H9.2V21H5a1.5 1.5 0 0 1-1.5-1.5z" />
    </svg>
  );
}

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
      <path
        d="M6 5h4.5v1.5a1.5 1.5 0 0 0 3 0V5H18a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-4h1.5a1.5 1.5 0 0 0 0-3H5V6a1 1 0 0 1 1-1z"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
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

export function GlobeFilled(props: IconProps) {
  return (
    <svg width="1em" height="1em" viewBox="0 0 24 24" fill="currentColor" aria-hidden {...props}>
      <path d="M9.0168 11C9.103 8.45621 9.51391 6.2064 10.1113 4.56357C10.4501 3.63192 10.8299 2.94833 11.2012 2.51636C11.5754 2.08113 11.8488 2 11.9999 2C12.1511 2 12.4245 2.08113 12.7986 2.51636C13.17 2.94833 13.5498 3.63192 13.8886 4.56357C14.486 6.2064 14.8969 8.45621 14.9831 11H9.0168Z" />
      <path d="M7.01573 11H2.04932C2.44365 7.02833 5.16174 3.74026 8.82476 2.51462C8.60616 2.93457 8.40869 3.39343 8.23172 3.88008C7.54188 5.77714 7.10242 8.26718 7.01573 11Z" />
      <path d="M15.1751 2.51462C15.3937 2.93457 15.5912 3.39343 15.7682 3.88008C16.458 5.77714 16.8975 8.26718 16.9841 11H21.9506C21.5562 7.02833 18.8381 3.74026 15.1751 2.51462Z" />
      <path d="M14.9831 13H9.0168C9.103 15.5438 9.51391 17.7936 10.1113 19.4364C10.4501 20.3681 10.8299 21.0517 11.2012 21.4836C11.5754 21.9189 11.8488 22 11.9999 22C12.1511 22 12.4245 21.9189 12.7986 21.4836C13.17 21.0517 13.5498 20.3681 13.8886 19.4364C14.486 17.7936 14.8969 15.5438 14.9831 13Z" />
      <path d="M15.1751 21.4854C15.3937 21.0654 15.5912 20.6066 15.7682 20.1199C16.458 18.2229 16.8975 15.7328 16.9841 13H21.9506C21.5562 16.9717 18.8381 20.2597 15.1751 21.4854Z" />
      <path d="M8.82476 21.4854C5.16174 20.2597 2.44365 16.9717 2.04932 13H7.01573C7.10242 15.7328 7.54188 18.2229 8.23172 20.1199C8.40869 20.6066 8.60615 21.0654 8.82476 21.4854Z" />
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
