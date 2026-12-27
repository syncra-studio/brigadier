//! The one line a wrong call gets: why, then the right form of that command, taken from its own
//! guide, so no form is written twice and no guide is printed for a slip.

/// The forms `guide` shows of `brigadier <cmd> …`, each without what the guide says of it.
fn forms(guide: &str, cmd: &str) -> Vec<String> {
    let head = format!("brigadier {cmd} ");
    let cut = |l: &str| l.trim().split("  ").next().unwrap_or("").to_string();
    // `brigadier browser <command>`: its guide lists the commands alone, two spaces in.
    if guide.starts_with(&format!("{head}<command>")) {
        return (guide.lines())
            .filter_map(|l| l.strip_prefix("  "))
            .filter(|l| !l.starts_with(' '))
            .map(|l| format!("{head}{}", cut(l)))
            .collect();
    }
    (guide.lines().map(str::trim))
        .filter(|l| l.starts_with(&head))
        // Several on a line: `brigadier sim pinch …   ·   twist …`.
        .flat_map(|l| l[head.len()..].split("   ·   "))
        .map(|form| format!("{head}{}", cut(form)))
        .collect()
}

/// The words of a form or a call that can name a command or a flag.
fn words(text: &str) -> impl Iterator<Item = &str> {
    text.split(|c: char| !c.is_ascii_alphanumeric() && c != '-')
}

/// What a form has right after its command: a verb, or several (`on|off|run|delete`).
fn verbs(form: &str) -> impl Iterator<Item = &str> {
    words(form.split(' ').nth(2).unwrap_or("")).filter(|w| !w.is_empty())
}

/// `why`, then the form in `guide` nearest to the call `args`: its command, then its words.
pub(crate) fn taught(why: &str, guide: &str, args: &[impl AsRef<str>]) -> String {
    let Some((cmd, said)) = args.split_first() else {
        return why.into();
    };
    let forms = forms(guide, cmd.as_ref());
    // The verb says most, then each flag; the first form where none is nearer. A form that opens
    // with a flag is that flag's, wherever the call has it: `start`'s later ones are the special ones.
    let near = |(at, form): &(usize, String)| -> (usize, usize) {
        let mut verbs = verbs(form);
        let verb = match form.split(' ').nth(2).is_some_and(|w| w.starts_with("--")) {
            true if verbs.any(|f| said.iter().any(|w| w.as_ref() == f)) => at + 1,
            true => 0,
            false => usize::from(said.first().is_some_and(|v| verbs.any(|f| f == v.as_ref()))),
        };
        let shared = |w: &&str| !w.is_empty() && words(form).skip(2).any(|f| f == *w);
        (verb, said.iter().map(AsRef::as_ref).filter(shared).count())
    };
    let nearest = (forms.into_iter().enumerate().rev()).max_by_key(near);
    nearest.map_or_else(|| why.into(), |(_, form)| format!("{why} Use `{form}`."))
}

/// A verb `cmd` doesn't have, or none: `why`, then the ones its guide shows.
pub(crate) fn listed(why: &str, guide: &str, cmd: &str) -> String {
    let forms = forms(guide, cmd);
    let mut all: Vec<&str> = vec![];
    for verb in forms.iter().flat_map(|f| verbs(f)) {
        if !all.contains(&verb) {
            all.push(verb);
        }
    }
    format!("{why} `brigadier {cmd}` takes {}.", all.join(", "))
}
