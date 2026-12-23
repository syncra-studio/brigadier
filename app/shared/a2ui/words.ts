/** What the widgets that show something say for themselves. */
export const WIDGET_WORDS = {
  search: (rows: string) => `Search ${rows}`,
  sortBy: (column: string) => `Sort by ${column}`,
  showAll: (count: number) => `Show all ${count}`,
  showFewer: "Show fewer",
  chartFailed: "The chart couldn’t be drawn, so this is its text.",
  noValue: "–",
  done: "Done",
  current: "Current",
  upcoming: "Upcoming",
  warning: "Warning",
  error: "Error",
  steps: "Steps",
  previous: "Previous",
  next: "Next",
};
