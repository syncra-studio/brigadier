//! The user's own words about a mockup, verbatim, and the references they gave: taken from their
//! chat or the offer card's field, kept on the record, and given to its worker apart from the lead's.

use super::*;

/// An offer the user answered in their own words: kept, with them, till the lead starts from them.
pub(super) fn answered_offer(m: &Mockup) -> bool {
    m.status == Status::Offered
        && (m.cards.iter()).any(|c| c.kind == CardKind::Offer && c.answered.is_some())
}

/// An offer the user answered in their own words, which the lead starts from now: its words, kind
/// and references go on into `base`, theirs first; one older than an hour is only cleared.
pub(super) fn carry(lead: &Path, all: Vec<Mockup>, base: &mut Mockup) {
    let now = brigadier_frames::log::now_ms();
    for was in all.into_iter().filter(answered_offer) {
        let at = was.id.trim_start_matches("m-").parse::<u64>().unwrap_or(0);
        if now.saturating_sub(at) < 3_600_000 {
            if was.kind == Kind::Direction {
                base.kind = Kind::Direction;
            }
            let mut said = was.said;
            for w in std::mem::take(&mut base.said) {
                if !said.contains(&w) {
                    said.push(w);
                }
            }
            base.said = said;
            for r in was.refs {
                if !base.refs.contains(&r) {
                    base.refs.push(r);
                }
            }
        }
        let _ = fs::remove_file(record::path(lead, &was.id));
    }
}

/// The user's latest message or messages in session `me`'s chat, verbatim: those since its agent's
/// last word before them, the newest three at most, each cut at 4,000 characters.
pub(super) fn said(data: &Path, me: &str) -> Vec<String> {
    let all = crate::relay::archive(data, me, false);
    let mut out: Vec<String> = (all.iter().rev())
        .skip_while(|e| e.from != "user")
        .take_while(|e| e.from == "user")
        .map(|e| e.text.trim())
        .filter(|t| !t.is_empty())
        .take(3)
        .map(|t| match t.char_indices().nth(4000) {
            Some((at, _)) => format!("{}…", &t[..at]),
            None => t.to_string(),
        })
        .collect();
    out.reverse();
    out
}

/// `--ref`'s links and image files, each line one: a link as given, a file as its whole path from
/// session `me`'s folder, refused when it isn't there.
pub(super) fn refs(data: &Path, me: &str, given: Option<String>) -> Result<Vec<String>, String> {
    let cwd = core::load(data, me)
        .map(|s| PathBuf::from(s.cwd))
        .unwrap_or_default();
    let mut out = vec![];
    for r in given
        .iter()
        .flat_map(|g| g.lines())
        .map(str::trim)
        .filter(|r| !r.is_empty())
    {
        let r = match web(r) {
            true => r.to_string(),
            false => {
                let path = cwd.join(r);
                if !path.is_file() {
                    return Err(format!(
                        "--ref takes a link (http or https) or an image file; {} isn't one.",
                        path.display()
                    ));
                }
                path.display().to_string()
            }
        };
        if !out.contains(&r) {
            out.push(r);
        }
    }
    Ok(out)
}

/// The user's own words and references, as the brief and a note give them: theirs, apart from the
/// lead's line, and winning where the two differ.
pub(super) fn theirs(said: &[String], refs: &[String]) -> String {
    let mut out = String::new();
    if !said.is_empty() {
        let quoted: Vec<String> = (said.iter())
            .map(|w| {
                w.lines()
                    .map(|l| format!("> {l}"))
                    .collect::<Vec<_>>()
                    .join("\n")
            })
            .collect();
        out += &format!(
            "\n\nThe user's own words about it, verbatim (where the line above differs, theirs win):\n{}",
            quoted.join("\n>\n")
        );
    }
    if !refs.is_empty() {
        let listed: Vec<String> = refs.iter().map(|r| format!("- {r}")).collect();
        out += &format!(
            "\n\nReferences the user gave:\n{}\nOpen each link with `brigadier browser open <url>` and look at its picture (`brigadier browser screenshot`), and look at each image file. Anchor the variants on them, and say in each --why what it took from which.",
            listed.join("\n")
        );
    }
    out
}
