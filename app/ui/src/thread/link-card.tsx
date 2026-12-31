// A web link's card on hover or focus: what the reply's own turn already knows of the page, never fetched for it.
import { createContext, type ReactElement, useContext } from "react";

import { type PageSource, shownLink, siteOf } from "../../../shared/session/sources";
import { useThreadSource } from "../daemon";
import { HoverCard } from "../pull-requests/hover-card";
import type { Item, Turn } from "./item";

/** The turn whose reply the links are in. */
export const LinkTurn = createContext<Turn | undefined>(undefined);

const keyOf = (url: string) => shownLink(url.replace(/#.*$/, ""));

/** The page's title and words, from the turn's sources, or while it still runs from what its searches and fetches gave. */
function pageOf(href: string, turn: Turn | undefined, items: readonly Item[]): PageSource | undefined {
  if (!turn) return undefined;
  const key = keyOf(href);
  const running = items.flatMap((item) => (item.turnId === turn.id && "pages" in item ? (item.pages as PageSource[]) : []));
  const pages = [...(turn.sources ?? []), ...running].filter((page) => (page.title || page.snippet) && keyOf(page.url) === key);
  return pages.find((page) => page.snippet) ?? pages[0];
}

function LinkFacts({ href }: { href: string }) {
  const page = pageOf(href, useContext(LinkTurn), useThreadSource().get()?.items ?? []);
  if (!page) return <span className="max-h-40 overflow-y-auto text-xs wrap-anywhere text-muted-foreground">{href}</span>;
  return (
    <>
      <span className="truncate text-xs text-muted-foreground">{siteOf(href)}</span>
      {page.title && <span className="line-clamp-3 text-sm wrap-anywhere text-foreground">{page.title}</span>}
      {page.snippet && <span className="line-clamp-3 text-xs wrap-anywhere text-muted-foreground">{page.snippet}</span>}
    </>
  );
}

export function LinkCard({ href, children }: { href: string; children: ReactElement }) {
  return <HoverCard card={<LinkFacts href={href} />}>{children}</HoverCard>;
}
