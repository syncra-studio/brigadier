// Pictures @openai/apps-sdk-ui doesn't have, so they are drawn here: a filled pull request, and Add-ons.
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

/** Add-ons (Phosphor's shapes, bold, MIT). */
export function Shapes(props: IconProps) {
  return (
    <svg width="1em" height="1em" viewBox="0 0 256 256" fill="currentColor" aria-hidden {...props}>
      <path d="M71.49,60.55a12,12,0,0,0-23,0l-36,120A12,12,0,0,0,24,196H96a12,12,0,0,0,11.49-15.45ZM40.13,172,60,105.76,79.87,172ZM212,74a54,54,0,1,0-54,54A54.06,54.06,0,0,0,212,74Zm-84,0a30,30,0,1,1,30,30A30,30,0,0,1,128,74Zm96,70H136a12,12,0,0,0-12,12v52a12,12,0,0,0,12,12h88a12,12,0,0,0,12-12V156A12,12,0,0,0,224,144Zm-12,52H148V168h64Z" />
    </svg>
  );
}
