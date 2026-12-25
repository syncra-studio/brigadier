//! What an agent reads about `brigadier mockup`: the chat's few lines, and the whole guide in the
//! brief of the worker that draws.

/// `brigadier help mockup`: all the chat's own agent has to know.
pub const HELP: &str = "MOCKUPS: a set of designs, live in a card in the chat, that the user tries, compares, comments on and has built.

brigadier mockup draw \"<set>\" --level 0|1|2 --count <n> \"<the user's words, whole>\"   start a new set
brigadier mockup draw \"<set or design>\" --round new|same --design \"<name>\" \"<the user's words, whole>\"   a new round, or a change in place
brigadier mockup drop <design>…                                          take designs out; their card stays, marked so
brigadier mockup build <design>                                          build it
brigadier mockup list                                                    every set, its designs, their rounds and comments

One worker draws a set and makes each later change to it. You never draw, and never open its files, pictures or pages.

1) Before a new set, always ask both of these on one question card. Leave one out only when the user's own words in this
   chat answer it. What they chose in another chat, your notes or a guess never does: each new chat asks again.
   - How many directions? One, Three, Five (--count 1, 3, 5).
   - How should they look? My app's own components (--level 0), A mix of mine and new pieces (--level 1), Surprise me (--level 2).
   Put nothing before these two, and ask before you research. Never ask these two for a set that is there.
2) draw, with the user's words as they wrote them, then the facts: which screen, its files, what it
   has to do, what must stay, the path of any picture they gave. Leave the ideas, their names and the layout to the
   worker, which sees the screen and you don't: no invented rules, sizes, states or styles. Only a direction the user
   described in their own words goes along, as --design \"<name>|<their idea>\", each. Also: --screen phone for a phone
   app, --dir <folder> when the project has several apps. Then end your turn: you hear when the designs are in the chat.
   Don't wait, and don't describe them.
3) What the user says about a design:
   - A change, a comment, another idea: pass it on with draw, word for word, with the path of any picture they gave.
     Name each design it touches or adds, --design \"<name>\" each: only those are touched, the chat shows only those, and
     the Mockups tab its whole round. Give one it adds, a mix or a new idea, a short name of its own.
   - Say each time which it is. Every earlier round stays as it was.
     --round new: they ask for a round, more options, another or a bolder take, the set redone on their feedback, or a mix
     of designs.
     --round same: a small fix, a comment, a correction such as \"that's not what I meant\", one color or one word. It changes
     the design in place, and its old look is gone.
     Unclear: a design is to look or feel different, and they don't say whether the old one stays. Never pick for them:
     ask on one question card before you draw, \"New round\" or \"Replace in place\".
     The same while a set is being drawn. --round new then ends the round being drawn: its designs stay as the user sees
     them. --round same joins it. Before any of its designs can be seen, leave --round out: it joins.
     A name means the newest design called so. One of an earlier round goes by its id, as list and a comment on it say.
   - They don't like the set: draw a new round of it at once, with all they said and the names of what they turned down.
     Ask no card again. Stay with designs however often this happens: never change the
     app's own code for it till the user picks one or says so.
   - A question: answer it, and change nothing.
   - \"Build this\": run build. It starts the builder; never build it yourself.

A design keeps its name through changes and rounds. Older cards stay as they were.
The worker's own: `brigadier mockup look <folder | file.html>` checks what it drew, `show` puts it in the chat.
";

/// How a page is written, checked and shown: in the drawing worker's brief alone.
const GUIDE: &str = include_str!("guide.txt");

/// Before a new set, unless the user said.
pub(super) const ASK: &str = "This would be a new set. Ask the user first, on one question card, unless their own words in this chat say it (what they chose in another chat never counts): how many directions (One, Three, Five), and how they should look: My app's own components (--level 0), A mix of mine and new pieces (--level 1), Surprise me (--level 2). Then run this again with --level and --count.";

/// A draw on set `b`, which is there, that doesn't say which round it is for.
pub(super) fn which(b: &brigadier_core::board::Board) -> String {
    format!(
        "\"{}\" has designs already, in round {}: say which this is, and run it again. --round new, beside them: the user asks for a round, more options, another or a bolder take, the set redone on their feedback, or a mix of designs. --round same, in place: a small fix, a comment, a correction such as \"that's not what I meant\", one color or one word. Name with --design only the designs they talk about. Unclear, when a design is to look or feel different and they don't say whether the old one stays: never pick for them, ask first, on one question card, \"New round\" or \"Replace in place\".",
        b.title,
        b.last_round()
            .max(b.stage.as_ref().map_or(0, |_| b.round()))
    )
}

/// What its worker reads as a new round ends `round`, which it was still drawing.
pub(super) fn closed(round: u32) -> String {
    format!(
        "\n\nThe user wants a new round now, so round {round} has ended: its designs are in the chat as your last looks left them. Stop work on it, and don't look at or show its pages again."
    )
}

/// A new round asked for while one is being drawn.
pub(super) fn drawing(b: &brigadier_core::board::Board) -> String {
    format!(
        "Round {} of \"{}\" is being drawn, and none of its designs can be seen yet. Run this again without --round: it joins that round.",
        b.round(),
        b.title
    )
}

/// A change in place to design `f` while another round of its set is being drawn, a `fresh` one or not.
pub(super) fn elsewhere(
    b: &brigadier_core::board::Board,
    f: &brigadier_core::board::Frame,
    fresh: bool,
) -> String {
    let (name, title, round) = (&f.name, &b.title, b.round());
    let mut out = format!(
        "{name} ({}) is in round {}, and round {round} of \"{title}\" is still being drawn. To change that one in place, run this again once round {round} is shown.",
        f.id,
        f.nth_round()
    );
    if fresh && b.drafts().next().is_none() {
        out += &format!(" Without --round, this joins round {round} instead.");
    }
    out
}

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

/// Which designs a change to set `b` is about, by name, with the idea of each that has one.
pub(super) fn about(b: &brigadier_core::board::Board, designs: &[(&str, &str)]) -> String {
    let mut out = String::new();
    for (name, why) in designs {
        out += if out.is_empty() {
            "\n\nThe designs this is about:"
        } else {
            ""
        };
        out += &format!("\n- {name}");
        if !super::drafts::all(b).any(|f| super::drafts::alike(&f.name, name)) {
            out += " (new: draw it under this name)";
        }
        if !why.is_empty() {
            out += &format!(": {why}");
        }
    }
    out
}

/// The brief of the worker that draws a set: `there`, its designs already in the chat and where
/// each was drawn, with the `change` the user wants now.
pub(super) fn designer(
    b: &brigadier_core::board::Board,
    folder: &str,
    app: &str,
    there: &str,
    change: Option<&str>,
) -> String {
    let screen = match b.screen.as_str() {
        "phone" => "a phone",
        _ => "a desktop",
    };
    let now = match change {
        Some(change) => format!(
            "\n\nThese designs of it are in the chat already:{there}\n\nThe user now wants this, and nothing else changed:\n{change}"
        ),
        None => String::new(),
    };
    format!(
        "Draw the set of designs \"{}\" for {screen}. The user asked for it in another chat, where your designs show.

What they asked for:
{}{now}

How it should look: {}

Write in {folder}, and nowhere else. {app}
Commit nothing and start no server.

The user holds each design next to the best product they know, and picks one or none. A safe one fails: today's screen with its parts moved around, a layout any app could have, or a look that is a little off from their own app. So does one that works and that nobody would want.
They watch an empty card in the chat till the first design is in it, then see each one get better. Don't dawdle, but thinking first is worth the wait.

1) See the app with your own eyes: its code doesn't tell you how it looks. Use the picture the user gave, or today.png beside your pages. Else get one of this screen, or of the screen nearest to it, and keep it there as today.png: `brigadier browser` where the app is served already, `brigadier computer` for a desktop app that is open, a running simulator, or a picture in the project. Only look: click, type and start nothing in the user's own app. Then learn the screen from its own files. With no picture to be had in a few tries, make one: lay the screen out as it is today from its real parts and markup in a today.html, look at it at `--width 1440`, or 393 for a phone, so that only you see it, save that picture as today.png and delete today.html, but keep its code: step 3 is built from it. Of a part you will import, print only its props and one place that uses it; look up a class or a color by its name. Never print a whole stylesheet or a folder of files: it fills your memory, and the user waits minutes while it is cleared.
2) Think before you draw, and write it down in a few lines for yourself. Who opens this screen, how often, to do what, and what slows them down today? How do the two or three best products at this same job solve it, and why does that work? Search the web for it if you can. Then give each design one idea that takes a step or a choice away, or shows what the user had to look for. Say in one sentence what is new in it and what the eye goes to first. If the sentence could be \"today's screen, but\", or two designs could share it, find another. An idea the user described above stays theirs: make it as strong as it can be.
3) First make what always stands around the screen, such as a sidebar and a top bar, in a file of its own that every design uses. Where you laid today's screen out from its real parts, that is this file already: only take out what your designs replace. Hold its picture next to the real one till they match: colors, sizes, spacing, icons. A part of the app you can't import, copy: its markup and classes as they are, never your own version of it.
4) Draw one at a time, each in a page of its own, named as the design is: \"Waiting for you\" is waiting-for-you.html. Files already in that folder are this set's own: go on from them. A first version is the screen at rest, with its real content. The first look at it is `brigadier mockup look \"{folder}/<its file>.html\"`, with nothing after it: it gives you its picture and puts it in front of the user, who has only an empty card till then. Put right only what is broken in it, then draw the next, till every design is there. What opens, narrow widths and polish come after.
5) Now make each one great. Open its picture and the real app's, one after the other, and judge it as the most demanding designer you know would, who didn't draw it. Is the idea clear in two seconds, with no words to explain it? Does one thing lead? Is every part worth its place? Is the space composed, or only left over? Do the type, spacing and edges have a rhythm? Would it be taken for the real app? Is there one moment in it that people would show a friend? You are too close to your own work to see it fresh: if you can start a helper agent of your own, give it only the pictures of all the designs and of the real app and what the user asked for, none of your reasons, and ask it which one it would turn down first, why, and what is weakest in each. Write down what is weakest, the biggest first, and redraw that: the layout before the details, and the whole design where its idea doesn't land. Look and judge again, at least twice for each design, till that designer would have nothing left to say. The user's copy changes in place, so leave it working each time.
6) Then use it. Go through what the user came to do from start to end, with real clicks and keys, such as `--click \"Project\" --type \"web\"`, and at a narrow width. Whatever opens is as much the design as the rest, often more: look at every menu, list and dialog, with real content in it, and judge it the same way.
7) When you would be proud of any of them, `brigadier mockup show \"{folder}\"` puts the whole set in the chat.

A design is known by its name. Draw it again under that name and it is replaced in the round you are drawing; in a new round it stands beside the earlier one, which stays as it was. A new name joins the round; one with no page there stays as it is.
Later messages bring the user's changes and comments: change only what they ask, in the page that design is in, look, judge the picture as before, and show again. For a question, answer and change nothing.
End with one short plain sentence on what you drew.

{GUIDE}",
        b.title,
        b.brief,
        level(b.level)
    )
}
