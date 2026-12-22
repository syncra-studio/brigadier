//! What a setup run's output says of how it ended.

/// How a setup run ended, in the CLI's own words: the last line it printed, with the
/// terminal's escapes (colours, cursor moves, links, titles) taken out [D2077]. Windows
/// PowerShell follows an error with where it happened; the line before that says what did.
pub fn reason(out: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(out);
    let (mut plain, mut chars) = (String::new(), text.chars().peekable());
    while let Some(c) = chars.next() {
        if c != '\x1b' {
            if !c.is_control() || c == '\n' || c == '\r' {
                plain.push(c);
            }
            continue;
        }
        match chars.next() {
            // CSI: parameters up to a final byte. A move back or to a column starts the line again,
            // as a spinner redraws its frame ("\x1b[999D\x1b[J").
            Some('[') => {
                if let Some('D' | 'G') = chars.find(|c| ('@'..='~').contains(c)) {
                    plain.push('\r');
                }
            }
            // OSC (links, titles) and the other strings: up to BEL or ESC \.
            Some(']' | 'P' | 'X' | '^' | '_') => {
                while let Some(c) = chars.next() {
                    if c == '\x07' || (c == '\x1b' && chars.next_if_eq(&'\\').is_some()) {
                        break;
                    }
                }
            }
            // The rest: one byte after any intermediates.
            Some(' '..='/') => _ = chars.find(|c| !(' '..='/').contains(c)),
            _ => {}
        }
    }
    let error = plain.rfind("+ CategoryInfo");
    let place = |l: &str| {
        let at = l.rsplit(':').next().unwrap_or_default();
        l.starts_with('+') || (!at.is_empty() && at.chars().all(|c| c.is_ascii_digit()))
    };
    // A line's own words, without the box-drawn gutter some CLIs draw ("│", "▲", "└"); the last
    // line of more than one word, as one alone is an outro ("Done") after what it says.
    let lines = plain[..error.unwrap_or(plain.len())]
        .rsplit(['\r', '\n'])
        .map(|l| l.trim_start_matches(|c: char| c.is_whitespace() || ('─'..='➿').contains(&c)))
        .map(str::trim_end)
        .filter(|l| !l.is_empty() && !(error.is_some() && place(l)));
    let last = lines
        .clone()
        .find(|l| l.contains(' '))
        .or(lines.clone().next());
    last.map(String::from)
}
