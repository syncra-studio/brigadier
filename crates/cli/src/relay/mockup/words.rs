//! What an agent reads about `brigadier mockup`: the chat's few lines, and the whole guide in the
//! brief of the worker that draws.

/// `brigadier help mockup`: all the chat's own agent has to know.
pub const HELP: &str = "MOCKUPS: a set of designs, live in a card in the chat, that the user tries, compares, comments on and has built.

brigadier mockup draw \"<set>\" --level 0|1|2 \"<the user's words, whole>\"   start a new set
brigadier mockup draw \"<set or design>\" \"<the user's words, whole>\"        change one, add to it, or mix
brigadier mockup drop <design>…                                          take designs out; their card stays, marked so
brigadier mockup build <design>                                          build it
brigadier mockup list                                                    every set, its designs and comments

One worker draws a set and makes each later change to it. You never draw, and never open its files, pictures or pages.

1) Before a new set, ask on one question card only what the user hasn't said:
   - How many directions? One, Three, Five.
   - How should they look? My app's own components (--level 0), A mix of mine and new pieces (--level 1), Surprise me (--level 2).
   Never ask before changing a set that is there.
2) draw, with the user's words as they wrote them, then what they mean by them: the screen, its files, how many
   directions. Always --design \"<name>|<angle>\" for each direction, in the user's words where they described it, else
   a short name and an idea of your own: the user sees them drawn one by one, by these names. Also: --screen phone for
   a phone app, --dir <folder> when the project has several apps. Then end your turn: you hear when the designs are in
   the chat. Don't wait, and don't describe them.
3) What the user says about a design:
   - A change, a comment, another idea: pass it on with draw, word for word, with the path of any picture they gave.
   - A question: answer it, and change nothing.
   - \"Build this\": run build. It starts the builder; never build it yourself.

A design keeps its name through changes. Older cards stay as they were.
The worker's own: `brigadier mockup look <folder | file.html>` checks what it drew, `show` puts it in the chat.
";

/// How a page is written, checked and shown: in the drawing worker's brief alone.
const GUIDE: &str = include_str!("guide.txt");

/// Before a new set, unless the user said.
pub(super) const ASK: &str = "This would be a new set. Ask the user first, on one question card, what they haven't said yet: how many directions (One, Three, Five), and how they should look: My app's own components (--level 0), A mix of mine and new pieces (--level 1), Surprise me (--level 2). Then run this again with --level.";

/// How far from the app's own look a set goes.
fn level(level: u8) -> &'static str {
    match level {
        0 => {
            "My app's own components: import the project's real components, icons and theme, and lay them out as the app does. Where it has no web ones, plain HTML in its colors, fonts and spacing."
        }
        1 => {
            "A mix of mine and new pieces: the project's theme and components, with new ones in the same visual language."
        }
        _ => {
            "Surprise me: a fresh, cohesive visual language. Keep what the screen does and says, not its old styling."
        }
    }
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

The user is watching and wants the first design within two minutes. So:

1) Read only what this screen needs: the part of its code that lays it out, its copy, its theme. Search, then read small parts, never a whole large file or folder. Start drawing as soon as you know what the screen says and how it looks.
2) Draw one design at a time, the first one named above first, each in a page of its own, named as the design is: \"Waiting for you\" is waiting-for-you.html. Files already in that folder are this set's own: go on from them.
3) `brigadier mockup look \"{folder}/<its file>.html\"` as soon as it's whole. Once it works the user can try it, so look before you start the next. Read its picture, and fix what is wrong. Take no picture of other states unless the design is about one.
4) Go on till every design has passed. Then `brigadier mockup show \"{folder}\"` puts the whole set in the chat.

A design is known by its name. Draw it again under that name and it is replaced; a new name joins the set; one with no page there stays as it is.
Later messages bring the user's changes and comments: change only what they ask, in the page that design is in, look at that page, and show again. For a question, answer and change nothing.
End with one short plain sentence on what you drew.

{GUIDE}",
        b.title,
        b.brief,
        level(b.level)
    )
}
