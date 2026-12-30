//! The thread in pages [D97, D98]: the newest rows first, then older pages as the view
//! scrolls up, and an island of turns around a row find goes to, the gap below it filled from
//! either side as it scrolls into view [D503].

use super::Thread;
use serde_json::{Value, json};
use std::collections::HashSet;

/// About how many rows the snapshot and each page carry [D98].
const PAGE: usize = 2000;

impl Thread {
    /// The messages a rewind can go back to, when they changed [D384].
    pub(super) fn send_points(&mut self, out: &mut Value) -> bool {
        let points = self.fold.points();
        let changed = points != self.points;
        if changed {
            out["rewind"] = points.clone().into();
            self.points = points;
        }
        changed
    }

    /// The view's Session with only its newest page of rows, and every subagent's row, a page's or
    /// not, for the list of them; what changed so far counts as sent.
    /// Given `from` and `to` (`n`s), it reaches back to row `from`'s turn and ends before row `to`:
    /// a view opened again gets the rows it held, an island's too, so its place comes back [D516].
    pub fn session(&mut self, id: &str, title: &str, from: Option<u64>, to: Option<u64>) -> Value {
        self.session_page(id, title, from, to, false)
    }

    /// Phone pages may start inside a very long turn. Its turn and folds still accompany the rows.
    pub fn session_page(
        &mut self,
        id: &str,
        title: &str,
        from: Option<u64>,
        to: Option<u64>,
        small: bool,
    ) -> Value {
        self.take();
        let at = |n: u64| (n.saturating_sub(1) as usize).min(self.items.len());
        let end = to.map_or(self.items.len(), at);
        let floor = from.map_or(end, at).min(end);
        let start = if small {
            floor.min(self.phone_start(end, 64))
        } else {
            self.start(end, floor, PAGE)
        };
        let mut page = self.slice(start, end);
        page["id"] = id.into();
        page["title"] = title.into();
        page["setup"] = self.setup.clone();
        page["rewind"] = self.fold.points().into();
        page["places"] = self.board_places();
        page["subagents"] = self.items.batch(&self.agents).into();
        for (k, v) in self.requests().as_object().into_iter().flatten() {
            page[k] = v.clone();
        }
        page
    }

    /// The page just older than row `before` (an `n`), for a view scrolling up; or, given `after`,
    /// the page from row `after` on down, for one scrolling down from an island into its gap.
    pub fn older(&self, before: u64, after: Option<u64>, limit: Option<u64>) -> Value {
        let at = |n: u64| (n.saturating_sub(1) as usize).min(self.items.len());
        if let Some(limit) = limit {
            let size = limit.clamp(1, PAGE as u64) as usize;
            return match after {
                Some(n) => self.slice(at(n), (at(n) + size).min(self.items.len())),
                None => self.slice(self.phone_start(at(before), size), at(before)),
            };
        }
        match after {
            Some(after) => self.slice(at(after), self.end(at(after), PAGE)),
            None => self.slice(self.start(at(before), at(before), PAGE), at(before)),
        }
    }

    /// The whole turns around row `n`, about half a page on each side, for find going to a match
    /// far up: `before` and `after` say where the rows not sent start on each side.
    pub fn around(&self, n: u64, limit: Option<u64>) -> Value {
        let at = (n.saturating_sub(1) as usize).min(self.items.len().saturating_sub(1));
        if let Some(limit) = limit {
            let size = limit.clamp(1, PAGE as u64) as usize;
            let start = at.saturating_sub(size / 2);
            return self.slice(start, (start + size).min(self.items.len()));
        }
        let end = self.end(at, PAGE / 2);
        self.slice(self.start(end, at, PAGE), end)
    }

    // Prefer whole turns, but never pull a long turn's entire tool history onto the first screen.
    fn phone_start(&self, end: usize, size: usize) -> usize {
        let first = end.saturating_sub(size);
        if first == 0 {
            return 0;
        }
        self.items.warm(first - 1..end);
        (first..end)
            .find(|&i| !self.same_turn(i - 1, i))
            .unwrap_or(first)
    }

    fn same_turn(&self, a: usize, b: usize) -> bool {
        self.items[a]["turnId"] == self.items[b]["turnId"]
    }

    /// Where whole turns ending at row index `end` start, reaching down to `floor` and then up to
    /// about `size` rows and at least one turn.
    fn start(&self, end: usize, floor: usize, size: usize) -> usize {
        self.items
            .warm(floor.min(end.saturating_sub(size + 64))..end);
        let mut start = end;
        while start > 0 {
            let mut from = start - 1;
            while from > 0 && self.same_turn(from - 1, start - 1) {
                from -= 1;
            }
            if start < end && start <= floor && end - from > size {
                break;
            }
            start = from;
        }
        start
    }

    /// Where whole turns from row index `start` end, past about `size` rows.
    fn end(&self, start: usize, size: usize) -> usize {
        let mut end = (start + 1).min(self.items.len());
        while end < self.items.len() && (end - start <= size || self.same_turn(end - 1, end)) {
            end += 1;
        }
        end
    }

    /// Rows `start..end` with their turns and work, `before`: the `n` of the first, or null when
    /// nothing is older, and `after`: the `n` of the row past the last, or null at the newest.
    fn slice(&self, start: usize, end: usize) -> Value {
        self.items.warm(start..end);
        // Turns covered by rows in `start..end` (ignoring between-turn `""` rows), plus any
        // trailing empty turns when `end` reaches the newest row.
        let mut seen: HashSet<&str> = HashSet::new();
        for row in self.items.range(start..end) {
            if let Some(tid) = row["turnId"].as_str().filter(|t| !t.is_empty()) {
                seen.insert(tid);
            }
        }
        let mut first = None;
        let mut last = 0usize;
        for (i, t) in self.turns.iter().enumerate() {
            if t["id"].as_str().is_some_and(|id| seen.contains(id)) {
                first.get_or_insert(i);
                last = i + 1;
            }
        }
        let turns = match first {
            Some(lo) => {
                // A block is one line over all its turns: its earlier and later ones come too, without their rows.
                let head = self.turns[lo].get("block");
                let from = head.and_then(|h| self.turns[..lo].iter().rposition(|t| t["id"] == *h));
                let lo = from.unwrap_or(lo);
                let hi = if end == self.items.len() {
                    self.turns.len()
                } else {
                    let t = &self.turns[last - 1];
                    let head = t.get("block").unwrap_or(&t["id"]);
                    let to =
                        (self.turns[last..].iter()).rposition(|t| t.get("block") == Some(head));
                    to.map_or(last, |at| last + at + 1)
                };
                &self.turns[lo..hi]
            }
            None if end == self.items.len() && start == 0 => &self.turns[..],
            None => &self.turns[0..0],
        };
        let ids: HashSet<&Value> = turns.iter().map(|t| &t["id"]).collect();
        let work: Vec<&Value> = self
            .work
            .iter()
            .filter(|w| ids.contains(&w["turnId"]))
            .collect();
        let before = (start > 0).then(|| self.items[start]["n"].clone());
        let after = (end < self.items.len()).then(|| self.items[end]["n"].clone());
        let items: Vec<&Value> = self.items.range(start..end).collect();
        json!({"turns": turns, "items": items, "work": work, "before": before, "after": after})
    }
}
