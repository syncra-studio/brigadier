//! A `brigadier sim` call's words: its verb, its flags, and the rest.

use brigadier_core::adapters::guard::asked;

/// Flags that take a value.
const VALUED: &str = "--device --expect --last --app --grep --ms --for --query --edge --at --in --corner --model --os --name --credential --field";

pub(in crate::sim) struct Words<'a> {
    pub verb: &'a str,
    pub rest: Vec<&'a str>,
    pub flag: Vec<(&'a str, &'a str)>,
    pub json: bool,
    pub batch: bool,
    /// Whether its `--asked` quotes the user; None without one.
    pub asked: Option<bool>,
}

impl Words<'_> {
    /// What a refusal of something only the user may ask for ends with: how to say they asked for `what`.
    pub fn unless_asked(&self, what: &str) -> String {
        let wrong = match self.asked {
            Some(_) => asked::NOT_QUOTED,
            None => "",
        };
        format!(
            "{wrong}Only if the user asked for {what}, add --asked and, {}.",
            asked::QUOTE
        )
    }

    pub fn get(&self, name: &str) -> Option<&str> {
        self.flag.iter().find(|(k, _)| *k == name).map(|(_, v)| *v)
    }
}

pub(super) fn words(args: &[String]) -> Result<Words<'_>, String> {
    let mut w = Words {
        verb: "",
        rest: vec![],
        flag: vec![],
        json: false,
        batch: false,
        asked: None,
    };
    let mut it = args.iter().map(String::as_str);
    while let Some(a) = it.next() {
        match a {
            // `set sms <from> "<text>"`: the text is the text, flag-shaped or not.
            v if w.verb == "set" && w.rest.len() == 2 && w.rest[0] == "sms" => w.rest.push(v),
            // Text to type or put on the clipboard is the text, flag-shaped or not: only its verb's own flags are flags.
            v if (w.verb == "type" || w.verb == "clipboard" && w.rest.first() == Some(&"set"))
                && !matches!(v, "--json" | "--device" | "--expect") =>
            {
                w.rest.push(v)
            }
            "--json" => w.json = true,
            f @ ("--interactive" | "--ids" | "--choices") => w.flag.push((f, "")),
            // After `--`, all is the app's own arguments.
            "--" => w.rest.extend(&mut it),
            f if VALUED.split(' ').any(|v| v == f) => {
                let v = it.next().ok_or(format!("{f} takes a value."))?;
                w.flag.push((f, v));
            }
            f if f.starts_with("--") && f != "--errors" => {
                let why = format!("Not sent: there's no flag {f}.");
                return Err(crate::sim::wrong(&why, w.verb));
            }
            v if w.verb.is_empty() => w.verb = v,
            v => w.rest.push(v),
        }
    }
    if args.iter().any(|a| a == "--errors") {
        w.flag.push(("--errors", ""));
    }
    let snapshot_flags = ["--interactive", "--query", "--ids"];
    if w.verb != "snapshot" && snapshot_flags.iter().any(|f| w.get(f).is_some()) {
        return Err("Only snapshot takes --interactive, --query or --ids.".into());
    }
    if w.verb == "alert" {
        crate::sim::alert::action(&w.rest)?;
    }
    Ok(w)
}
