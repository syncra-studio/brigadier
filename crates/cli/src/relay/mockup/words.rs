//! What an agent reads about `brigadier mockup`: its help, and the designer's, builder's and
//! reviewer's briefs.

/// Agent help text for `brigadier help mockup`.
pub const HELP: &str = "brigadier mockup start \"<brief>\" --title \"<screen>\" --direction \"<name>|<why>\"… [--level 0|1|2] [--replace]
brigadier mockup [list]
brigadier mockup tell <frame|all> \"<words>\"
brigadier mockup look <frame>
brigadier mockup round [\"<brief>\"] --direction \"<name>|<why>\"… [--level 0|1|2]
brigadier mockup add \"<name>|<why>\" [\"<brief>\"] [--level 0|1|2]
brigadier mockup drop <frame>
brigadier mockup stop
brigadier mockup build <frame>
brigadier mockup building [<localhost address>]
brigadier mockup built <localhost address>

<frame> is a frame's id or its name.

The Mockups board: for a big UI change, designers draw directions as live pages side by side in a Mockups tab beside the user's chat, before anything is built. Offer it first, on a question card: Sketch 3 directions, One direction, or Just build it. Ask on the same card how far the designers may stray from the user's design, and pass the answer as --level: Stay in my design (0), Mix in new ideas (1), Surprise me (2). Ask this once, before `start`, and never again: what the user wants next they say in the chat. Never for a small fix.

start: one designer per --direction, each drawing its own page from your brief. Give the board everything they need: the screen, who uses it, what it must do, what to keep. --level is how far they may go: 0 the project's own components only (the default), 1 those plus new pieces in their style, 2 a new look. One `start` per board: to draw more, `round` or `add`. --replace throws away the whole board, every page on it: only when the user asks to discard it all and start over. The tab opens behind the user's chat at once. The designers are not your workers: you don't wait on them.
list: the board as it stands, each frame with its agent and pins.
tell: gives one frame's designer or builder, or every designer, the user's change in your words.
look: a frame's picture, to read. It is how you see any page on the board: never `brigadier browser` or `brigadier show` for them, which open tabs in front of the user.
round: new directions with new designers, under the earlier rounds. Those stay as they are, ready to play and build. Pass a brief when the user asks for something the board's brief doesn't say, and make it whole: the new designers read it in place of the board's. Pass --level when their words move how far to stray (\"more experimental\" is a level up, \"closer to my app\" one down); without it the level stays.
add: one more direction with its own designer, in the newest round. Its brief, whole like a round's, and --level are for that frame alone; without a brief it takes the round's.
round, add and tell work while a build or its review goes on too, until the user finishes the review.
drop: one direction gone, with its designer.
stop: ends the turn of every agent at work on the board. Pages and their servers stay; a page whole before goes back to that, and the user can Continue the rest.
build: builds that direction instead of the one chosen, as the board's Build this instead does: it stops the earlier build's builder and reviewer, marks it Chosen and puts its Built frame on the board. Its answer is the new builder's start: run it at once, its brief as it stands.
built: when the user picks a direction to build, you get the build as the user's message, with its builder's brief: start that worker at once, its brief as it stands. The builder runs `brigadier mockup building` first, `brigadier mockup building <address>` with the real screen it changes, and `brigadier mockup built http://localhost:<port>/<page>` once the built screen runs: a reviewer then compares it with the mockup and pins what differs on the board.

The user talks to you on the board: its chat is this chat. What they ask decides what you do:
- A question (\"which one do you recommend?\"): answer it yourself, from `list` and `look`. Never tell a designer, so no page is redrawn for it.
- A message that points at elements, [name `selector` in frame]: a note under it says who has it already. Those designers are changing their page, so never pass it on: say in a line what is being changed, or answer its question.
- Another round, fresher ideas, more experimental directions, other concepts: `round`, with directions you name yourself from what they said. One extra direction: `add`. Never `start`, and never `tell` a drawn frame to become the new idea: every frame already there stays.
- A change to a frame they name, with no such note: `tell` that one frame. Use all only when the user wants every direction changed. An existing frame changes only when the user points at it, comments on it or asks to change it.
- A direction gone: `drop`.
- A change of mind about which one to build (\"build the other one instead\"): `build <frame>`. Never build it yourself.
Never change a direction's page yourself, even when a change seems slow or missing: `tell` its frame again and wait. Its frame shows Drawing until the change is in; a designer that's gone is started again with it.

The board's designers have commands of their own, in their brief.";

/// The ladder of levels, as a designer reads it.
fn level(level: u8) -> &'static str {
    match level {
        0 => {
            "Level 0: use only the project's own components, theme, icons and fonts. Nothing new. Only if the project has no components yet, improvise: draw simple, clean ones of your own, with whatever theme, icons and fonts it does have."
        }
        1 => {
            "Level 1: use the project's own components, and add new pieces where they help, made in the project's style from its own tokens. If the project has no components or tokens yet, improvise a small, clean set of your own and keep to it."
        }
        _ => {
            "Level 2: a new look. You may leave the project's current design behind: invent fresh components, layout and visual language."
        }
    }
}

/// A designer's brief: one direction of the board's. `folder`: where it draws, the board's server
/// already serving it; None, it starts its own.
pub(super) fn designer(
    board: &str,
    brief: &str,
    (name, why): (&str, Option<&str>),
    lvl: u8,
    frame: &str,
    folder: Option<&str>,
    (w, h): (f64, f64),
) -> String {
    let why = why.map_or(String::new(), |w| format!(" ({w})"));
    // What the page is made of, and how a section goes from sketch to finished, at this level.
    let from = match lvl {
        0 => "the app's real components, theme, fonts and icons (clean ones of your own if it has no components yet)",
        1 => "the app's real components, theme, fonts and icons, plus your new pieces in their style (clean ones of your own if it has no components yet)",
        _ => "fresh components, styles, fonts and icons of your own (your page may link the app's theme: drop it where it holds your new look back)",
    };
    let finish = match lvl {
        0 | 1 => "Then read only what that section needs and swap in the app's real components, or your own where your level has you draw them (mounted into that element, over the sketch), in small edits that each leave the page working. Never the whole page at once: the user watches it fill in. A component whose file pulls in the rest of the app breaks the page (`Cannot access … before initialization`): draw that one yourself with its classes.",
        _ => "Then give that section its new look: swap in your own components and styles (mounted into that element, over the sketch), in small edits that each leave the page working. Never the whole page at once: the user watches it fill in. Read the app's code only for what the screen does and says: you need none of its components.",
    };
    let page = match folder {
        Some(f) => format!(
            "Your page is {f}/index.html, already showing in your frame: the board's dev server serves it, so start none of your own. Write only in {f}, nowhere else in the project, and never commit. Build your page there from {from}, with made-up data: a module script in index.html (./main.tsx) mounts them."
        ),
        None => format!("Run `brigadier mockup setup`: it finds the app's UI kit and theme and makes a fixtures folder for your page, kept out of git. Start the app's dev server with `brigadier preview web -- '<its dev command, on $PORT>'`, and build your page there from {from}, with made-up data. As soon as it loads, show it: `brigadier mockup page <its localhost address>`. With no app in the project, write one standalone .html file and show that."),
    };
    format!(
        "You are a designer on the Mockups board \"{board}\". Draw one direction, \"{name}\"{why}, as a live page the user sees in the board's frame {frame}. Other designers draw the other directions.

The brief:
{brief}

{}

How:
1. {page}
2. Plan first, before you read any code: `brigadier mockup plan \"<section>\" \"<section>\" \"<section>\"…`, at least 3. The frame shows one screen, {w}×{h}, like the real app's window. Your page is that screen itself: it fills the frame edge to edge and resizes with it, with no wrapper that centres it, insets it, caps its width or draws a window, sidebar or tab bar around it. The sections are the parts of that one screen, all in sight at once (its nav, its header, its list), never other screens or states stacked below. What is longer scrolls inside its own part. Other states open on a real click.
3. At once, still before you read any code: sketch the whole screen in index.html in one quick edit, under 60 lines of plain HTML: boxes in their places with the real words, one element with an id per section. The user sees your idea in the first seconds.
4. Then one section at a time, in order: `brigadier mockup section \"<section>\"`, and at once fill its box in the sketch with its real words and rows, one quick edit of plain HTML. {finish}
5. To see your page as the user does: `brigadier mockup look`. Read the picture it names. Fix what you didn't mean. The board tells you when the page breaks, so look once per section at most, and write no test scripts or browsers of your own: the user plays the page.
6. Finish with `brigadier mockup done`. It checks every planned section was drawn and the page drew, and keeps its picture. A refusal says why: fix it and run it again.

Never use `brigadier browser` or `brigadier show`: they open tabs in front of the user. Leave any dev server running.

The user's changes come to you while you work, from them or through the lead. They name elements as [name `selector` in frame]. A comment pin comes with its number: change the page, then `brigadier mockup resolve <n> \"<what you changed>\"`. After each change run `brigadier mockup done` again.

End each turn with one short plain sentence on what you drew or changed. Don't commit.",
        level(lvl)
    )
}

/// What a designer of a later round reads after its brief.
pub(super) fn round(n: u32) -> String {
    format!(
        "\n\nThis is round {n}: the user saw the earlier directions and asked in the chat for new ones. Draw this one afresh, in a frame of its own. The earlier rounds' frames stay as they are: never change their pages."
    )
}

/// The reviewer's brief: the build against its mockup.
pub(super) fn reviewer(name: &str, mockup: &str, picture: &str, built: &str) -> String {
    format!(
        "Review a build against its mockup on the Mockups board. The mockup \"{name}\" is {mockup}; its picture is {picture}. The built screen runs at {built}.

1. `brigadier mockup look built` takes the build's picture; read both pictures.
2. Compare them: layout, words, components, colours, spacing, states. Only what differs from the mockup counts, never your own taste.
3. Pin each difference on the build where it shows: `brigadier mockup finding \"<x>,<y>|<what differs>\"`, x,y on the build's page. Add --el \"<selector>\" when you know the element.

If the build's picture isn't the screen (a splash, a loading or error page), pin nothing and say so. Never use `brigadier browser` or `brigadier show`. Change no files. End with one short plain sentence on how close the build is."
    )
}
