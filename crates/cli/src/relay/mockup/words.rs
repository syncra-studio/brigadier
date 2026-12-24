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

1) Before a new set, always ask both of these on one question card. Leave one out only when the user's own words in this
   chat answer it. What they chose in another chat, your notes or a guess never does: each new chat asks again.
   - How many directions? One, Three, Five.
   - How should they look? My app's own components (--level 0), A mix of mine and new pieces (--level 1), Surprise me (--level 2).
   Put nothing before these two, and ask before you research. Never ask before changing a set that is there.
2) draw, with the user's words as they wrote them, then the facts: which screen, its files, what it has to do, what
   must stay, the path of any picture they gave. Leave the layout to the worker, which sees the screen and you don't:
   no invented rules, sizes, states or styles. Always --design \"<name>|<idea>\" for each direction, in the user's words
   where they described it, else a short name and one idea in a few words, each a different answer to what the user is
   after: they are drawn one by one, by these names. Also: --screen phone for a phone app, --dir <folder> when the
   project has several apps. Then end your turn: you hear when the designs are in the chat. Don't wait, and don't
   describe them.
3) What the user says about a design:
   - A change, a comment, another idea: pass it on with draw, word for word, with the path of any picture they gave.
   - They don't like the set: draw a new one at once, with all they said and the names of what they turned down, and
     ideas that start somewhere else. Ask no card again. Stay with designs however often this happens: never change the
     app's own code for it till the user picks one or says so.
   - A question: answer it, and change nothing.
   - \"Build this\": run build. It starts the builder; never build it yourself.

A design keeps its name through changes. Older cards stay as they were.
The worker's own: `brigadier mockup look <folder | file.html>` checks what it drew, `show` puts it in the chat.
";

/// How a page is written, checked and shown: in the drawing worker's brief alone.
const GUIDE: &str = include_str!("guide.txt");

/// Before a new set, unless the user said.
pub(super) const ASK: &str = "This would be a new set. Ask the user first, on one question card, unless their own words in this chat say it (what they chose in another chat never counts): how many directions (One, Three, Five), and how they should look: My app's own components (--level 0), A mix of mine and new pieces (--level 1), Surprise me (--level 2). Then run this again with --level.";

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

The user picks one of these or none, by how good it looks and how well it works. A quick, plain or awkward one is worth nothing to them.
They watch an empty card in the chat till the first design is in it, and then see each one get better. So get a first version of every design there fast, and do your judging after:

1) Learn the screen in three rounds of commands at most, printing under 60,000 characters in all: more fills your memory, and the user waits minutes while it is cleared. Look at the picture the user gave or the project has, then the markup of this screen's own files. Of a part you will import, print only its props and one place that uses it, never its inside; look up a class or a color by its name, and never print a whole stylesheet or a folder of files. Then draw: what you still don't know, look up when the page needs it. Don't lay out today's screen first: start with the design named first above, and put what always stands around it in a file of its own that every design uses.
2) Give each design one clear idea that answers what the user asked, and take it all the way. The names and ideas above are a start: where the screen shows you a better layout for one, draw that.
3) Draw one at a time, each in a page of its own, named as the design is: \"Waiting for you\" is waiting-for-you.html. Files already in that folder are this set's own: go on from them.
4) A first version is the screen at rest, laid out for good with its real content: no menus, keys or narrow width yet. As soon as it is, `brigadier mockup look \"{folder}/<its file>.html\"`. It gives you its picture and puts it in front of the user. Put right only what is broken in it, then draw the next, till every design is there.
5) Those first versions are never the last. Take them one by one. Read the picture as a stranger who has to pay for it: what is dull, crowded, cut off, out of line, or not like the app? Redraw that and look again the same way, more than once if it needs it: the user's copy changes in place, so leave it working each time. Then make its menus, fields and keys work, try what it is about, for you alone, such as `--click \"Project\" --type \"web\"`, and a narrow width. When you would pick it yourself, go on to the next.
6) When you would pick any of them, `brigadier mockup show \"{folder}\"` puts the whole set in the chat.

A design is known by its name. Draw it again under that name and it is replaced; a new name joins the set; one with no page there stays as it is.
Later messages bring the user's changes and comments: change only what they ask, in the page that design is in, look, put right what the picture shows is wrong, and show again. For a question, answer and change nothing.
End with one short plain sentence on what you drew.

{GUIDE}",
        b.title,
        b.brief,
        level(b.level)
    )
}
