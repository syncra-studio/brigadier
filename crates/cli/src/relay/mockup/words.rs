//! What an agent reads about `brigadier mockup`: the chat's few lines, and the whole guide in the
//! brief of the worker that draws.

use super::rounds::Started;
use brigadier_core::board::{Board, Frame};
use brigadier_core::standing::extensions;

/// `brigadier help mockup`: all the chat's own agent has to know.
pub const HELP: &str = "MOCKUPS: sets of designs the user tries, comments on and has built. Each draw is a new round, with its own card in the chat. A worker draws them: never draw, or open its files or pictures, yourself.

brigadier mockup draw \"<set>\" --level 0|1|2 --count <n> \"<words>\"   a new set
brigadier mockup draw \"<set>\" --design \"<name>\"… \"<words>\"        its next round
brigadier mockup continue \"<set>\"
brigadier mockup build <design>
brigadier mockup list

1) Before a new set, ask both on one question card, before any research. Skip one only if the user's words in this chat answer it.
   - How many directions? One, Three, Five (--count)
   - How should they look? My app's own components (--level 0), A mix of mine and new pieces (1), Surprise me (2)
2) <words>: the user's own, whole, then facts: the screen, its files, what must stay, paths of pictures they gave. No ideas or checks of yours, and no languages, sizes, themes or states they didn't ask for: the build covers those. A direction they described: --design \"<name>|<their idea>\". Phone app: --screen phone. Several apps: --dir <folder>.
3) All they want next is the set's next round. Don't ask which kind; draw at once:
   - Changes, comments: a --design for each design they are about, by name or id, and no others. Likes one: that one. Two with fixes: those two.
   - A mix or a new idea: --design \"<new short name>|<what it is>\".
   - More, or they like none: no --design. It draws as many new ones as before, or --count.
   - Stopped or failed, and they only say go on: brigadier mockup continue \"<set>\".
   - Still drawing? Draw again the same way. \"One is enough\": --count 1.
4) After a draw, say in one short sentence what you asked for, and end your turn: the card in the chat shows the drawing as it goes, and you hear when it's ready. That sentence stays in the chat, so it must still be true then: not that it's being drawn, where it will show, or to wait. Don't describe the designs.
A question: answer it, change nothing. \"Build this\": run build, never build it yourself. Until then leave the app's code alone.
";

/// The forms a worker of a set can run, for a wrong call of its own.
pub(super) const WORKER: &str = "brigadier mockup look <page> [--width <pixels>] [--click \"<words>\"] [--type \"<text>\"] [--press <key>]
brigadier mockup built <local address or picture file>";

/// How a page is written, checked and shown: in the drawing worker's brief alone.
const GUIDE: &str = include_str!("guide.txt");

/// Before a new set, unless the user said.
pub(super) const ASK: &str = "This would be a new set. Ask the user first, on one question card, unless their own words in this chat say it (what they chose in another chat never counts): how many directions (One, Three, Five), and how they should look: My app's own components (--level 0), A mix of mine and new pieces (--level 1), Surprise me (--level 2). Then run this again with --level and --count.";

/// How far from the app's own look a set goes.
fn level(level: u8) -> &'static str {
    match level {
        0 => {
            "My app's own components: made of the project's real components, icons and theme, so it could ship in the app tomorrow. That is what it's made of, not how it's laid out: the layout and how it works are yours to rethink. Where it has no web ones, plain HTML in its colors, fonts and spacing."
        }
        1 => {
            "A mix of mine and new pieces: the project's theme and components, with new ones of your own where they make the idea stronger, so well matched that they look like the app's next version."
        }
        _ => {
            "Surprise me: a fresh, cohesive visual language. Keep what the screen does and says, not its old styling."
        }
    }
}

/// "Calm of round 1 (f1), its source kept in …".
fn source(f: &Frame) -> String {
    let kept = f.path.as_ref().map(|p| format!(", its source kept in {p}"));
    let kept = kept.unwrap_or_default();
    format!("{} of round {} ({}){kept}", f.name, f.nth_round(), f.id)
}

/// What the worker reads of the round a draw started, or changed, with the user's `words`.
pub(super) fn round(b: &Board, now: &Started, words: &str) -> String {
    let n = now.round;
    let mut out = String::new();
    if let Some(ended) = now.ended {
        out += &format!(
            "\n\nRound {ended} has ended with what the user could see of it. Don't work on it any more."
        );
    }
    if now.same && now.whys.is_empty() {
        return format!(
            "{out}\n\nThis is for round {n}, which you draw now. Its designs stay the same."
        );
    }
    out += &match now.same {
        _ if now.again => {
            format!("\n\nRound {n} goes on where it ended. Only this of it is left to draw:")
        }
        true => format!("\n\nRound {n} changes, before the user saw any of it. It now holds only:"),
        false => format!("\n\nThis is round {n} of the set. It holds only:"),
    };
    let mut new = 0;
    let its = b.round_designs(n).filter(|f| f.state == "drawing");
    for (f, why) in its.zip(&now.whys) {
        if f.name.is_empty() {
            new += 1;
            continue;
        }
        out += &format!("\n- {}", f.name);
        out += &match f.from.as_deref().and_then(|id| b.frame(id)) {
            Some(from) => format!(", drawn from {}", source(from)),
            None => ", a new one".into(),
        };
        if !why.is_empty() {
            out += &format!(": {why}");
        }
    }
    if new > 0 {
        let one = if new == 1 { "design" } else { "designs" };
        out += &format!(
            "\n- {new} new {one}, each under a short name of its own that no design of this set has yet"
        );
    }
    let said = format!("{words} {}", now.whys.join(" "));
    let ids: Vec<&str> = said.split(|c: char| !c.is_alphanumeric()).collect();
    let from = |f: &Frame| b.round_designs(n).any(|d| d.from.as_ref() == Some(&f.id));
    for f in b
        .designs()
        .filter(|f| ids.contains(&f.id.as_str()) && !from(f))
    {
        out += &format!("\n{} is {}.", f.id, source(f));
    }
    if b.designs().next().is_some() {
        out += "\nEvery other design and round stays as it is. Start from a kept source where the page in your folder is a different look by now, and never change the kept one.";
    }
    out
}

/// What the chat's agent reads of a draw.
pub(super) fn told(b: &Board, now: &Started) -> String {
    let its: Vec<&str> = b
        .round_designs(now.round)
        .filter(|f| f.state == "drawing")
        .map(|f| f.name.as_str())
        .collect();
    let mut names: Vec<String> = (its.iter().filter(|n| !n.is_empty()))
        .map(|n| n.to_string())
        .collect();
    match its.len() - names.len() {
        0 => {}
        1 => names.push("1 new design".into()),
        new => names.push(format!("{new} new designs")),
    }
    let ended = now.ended.map(|n| {
        let had = super::rounds::names(b, n);
        format!("Round {n} ended with {had}. ")
    });
    format!(
        "{}Round {} of \"{}\" is being drawn: {}. The card in the chat shows it as it goes. Say in one short sentence what you asked for, in words still true once it is drawn, nothing about waiting or where it will show, and end your turn: you hear when it is ready.",
        ended.unwrap_or_default(),
        now.round,
        b.title,
        names.join(", ")
    )
}

/// The brief of the worker that draws a set, for the round `of`: with the `change` the user wants
/// now where designs of it are there, and the extensions `on`.
pub(super) fn designer(
    b: &Board,
    folder: &str,
    app: &str,
    change: Option<&str>,
    of: &str,
    on: &[String],
) -> String {
    let look = extensions::words("look", on).concat();
    let screen = match b.screen.as_str() {
        "phone" => "a phone",
        _ => "a desktop",
    };
    let newest = |f: &&Frame| b.design(&f.name, 0).is_some_and(|n| n.id == f.id);
    let there: String = (b.designs().filter(newest))
        .map(|f| format!("\n- {}", source(f)))
        .collect();
    let now = change.map(|change| {
        let there = match there.is_empty() {
            true => String::new(),
            false => format!("\n\nThe user has these designs of it already:{there}"),
        };
        format!("{there}\n\nThe user now wants this, and nothing else changed:\n{change}")
    });
    let now = format!("{}{of}", now.unwrap_or_default());
    format!(
        "Draw the set of designs \"{}\" for {screen}. The user asked for it in another chat, where your designs show.

What they asked for:
{}{now}

How it should look: {}

Write in {folder}, and nowhere else. {app}
Commit nothing and start no server.

The user holds each design next to the best product they know, and picks one or none. A safe one fails: today's screen with its parts moved around, a layout any app could have, or a look that is a little off from their own app. So does one that works and that nobody would want.
They watch an empty card in the chat till the first design is in it, then see each one get better. Don't dawdle, but thinking first is worth the wait.
These are sketches to choose from, not the finished screen: put your time in the idea and in how the screen looks at rest. Draw it in one language, at one size and in one theme, those the user sees today. Add no other language, size, theme, state or screen, and no long testing, unless the user's own words ask for it, even where the project's rules want it of finished work: the one they pick is then built with all of that.

1) See the app with your own eyes: its code doesn't tell you how it looks. Use the picture the user gave, or today.png beside your pages. Else get one of this screen, or of the screen nearest to it, and keep it there as today.png: `brigadier browser` where the app is served already{look}, or a picture in the project. Only look: click, type and start nothing in the user's own app. Then learn the screen from its own files. With no picture to be had in a few tries, make one: lay the screen out as it is today from its real parts and markup in a today.html, look at it at `--width 1440`, or 393 for a phone, so that only you see it, save that picture as today.png and delete today.html, but keep its code: step 3 is built from it. Of a part you will import, print only its props and one place that uses it; look up a class or a color by its name. Never print a whole stylesheet or a folder of files: it fills your memory, and the user waits minutes while it is cleared.
2) Think before you draw, and write it down in a few lines for yourself. Who opens this screen, how often, to do what, and what slows them down today? How do the two or three best products at this same job solve it, and why does that work? Search the web for it if you can. Then give each design one idea that takes a step or a choice away, or shows what the user had to look for. Say in one sentence what is new in it and what the eye goes to first. If the sentence could be \"today's screen, but\", or two designs could share it, find another. An idea the user described above stays theirs: make it as strong as it can be.
3) First make what always stands around the screen, such as a sidebar and a top bar, in a file of its own that every design uses. Where you laid today's screen out from its real parts, that is this file already: only take out what your designs replace. Hold its picture next to the real one till they match: colors, sizes, spacing, icons. A part of the app you can't import, copy: its markup and classes as they are, never your own version of it.
4) Draw one at a time, each in a page of its own, named as the design is: \"Waiting for you\" is waiting-for-you.html. Files already in that folder are this set's own: go on from them. A first version is the screen at rest, with its real content. The first look at it is `brigadier mockup look \"{folder}/<its file>.html\"`, with nothing after it: it gives you its picture and puts it in front of the user, who has only an empty card till then. Put right only what is broken in it, then draw the next, till every design is there. What opens and polish come after.
5) Now make each one great, in one pass. Open its picture and the real app's, one after the other, and judge it as the most demanding designer you know would, who didn't draw it. Is the idea clear in two seconds, with no words to explain it? Does one thing lead? Is every part worth its place? Is the space composed, or only left over? Do the type, spacing and edges have a rhythm? Would it be taken for the real app? Is there one moment in it that people would show a friend? Write down what is weakest, the biggest first, and redraw that: the layout before the details, and the whole design where its idea doesn't land. Look again, and go on to the next: only a design whose idea still doesn't land, or that has something broken in it, gets another pass. The user's copy changes in place, so leave it working each time.
6) Then make the one thing the user came to do work, with a real click or two, such as `--click \"Project\" --type \"web\"`, and look once at what it opens. The rest can stay at rest.
7) Look at each page as it is now and end your turn. That ends the round: what the user sees of it then never changes.

The user sees only the designs of the round you draw, each in the page named as it is.
Later messages bring the next round, with what the user said and the designs it holds: change only what they ask, look, judge the picture as before, and end your turn. For a question, answer and change nothing.
End with one short plain sentence on what you drew.

{GUIDE}",
        b.title,
        b.brief,
        level(b.level)
    )
}
