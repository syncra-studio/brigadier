/** A row search finds; `section` is the part of the page it sits in, `detail` opens a sub-page directly. */
export type SettingsRowCopy = { readonly label: string; readonly description?: string; readonly section?: string; /** Its old names, still found by search. */ readonly formerly?: readonly string[]; readonly detail?: string };

type Searched = { label: string; formerly?: readonly string[]; rows: readonly SettingsRowCopy[] };

/** Whether `texts` hold every word of the query. */
export const settingMatches = (query: string, ...texts: (string | undefined)[]) => {
  const text = texts.filter(Boolean).join(" ").toLowerCase();
  return query.toLowerCase().split(/\s+/).filter(Boolean).every((word) => text.includes(word));
};

/** Pages, then rows, whose words hold every word of the query. */
export function searchPages<P extends Searched>(pages: readonly P[], query: string): { page: P; row: SettingsRowCopy | null }[] {
  if (!query.trim()) return [];
  return [
    ...pages.filter((page) => settingMatches(query, page.label, ...(page.formerly ?? []))).map((page) => ({ page, row: null })),
    ...pages.flatMap((page) => page.rows.filter((row) => settingMatches(query, row.label, row.description, row.section, ...(row.formerly ?? []))).map((row) => ({ page, row }))),
  ];
}

/** Settings search's words. */
export const SEARCH_WORDS = { label: "Search settings", placeholder: "Search", none: "No settings match." } as const;
/** Where a found row is: its page, and the part of it. */
export const foundIn = (page: string, row: SettingsRowCopy) => (row.section ? `${page} › ${row.section}` : page);
