/** While a drag is on: the grabbing cursor everywhere and no text selection (theme.css), from the page's root so a
 * change elsewhere in the page never has to restyle all of it. */
export function grab(on: boolean) {
  document.documentElement.toggleAttribute("data-grabbing", on);
}
