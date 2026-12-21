//! What an agent reads about `brigadier mockup`: its help, and the designer's, builder's and
//! reviewer's briefs.

/// Agent help text for `brigadier help mockup`.
pub const HELP: &str = "brigadier mockup start \"<brief>\" --title \"<screen>\" --direction \"<name>|<why>\"… [--level 0|1|2] [--replace [--feature \"<title>\"]]
brigadier mockup [list]
brigadier mockup tell <frame|drawing|latest|all> \"<words>\" [--feature \"<title>\"]
brigadier mockup look <frame>
brigadier mockup round [\"<brief>\"] --direction \"<name>|<why>\"… [--level 0|1|2] [--feature \"<title>\"]
brigadier mockup add \"<name>|<why>\" [\"<brief>\"] [--level 0|1|2] [--feature \"<title>\"]
brigadier mockup drop <frame…|stopped> [--feature \"<title>\"]
brigadier mockup stop [--feature \"<title>\"]
brigadier mockup build <frame>
brigadier mockup building [<localhost address>]
brigadier mockup built <localhost address>

<frame> is a frame's id or its name. Ids are never the same in two features, so a command on a frame needs no --feature.

The Mockups board: for a big UI change, designers draw directions as live pages side by side in a Mockups tab beside the user's chat, before anything is built. Offer it first, on a question card: Sketch 3 directions, One direction, or Just build it. Ask on the same card how far the designers may stray from the user's design, and pass the answer as --level: Stay in my design (0), Mix in new ideas (1), Surprise me (2). Ask this once, before `start`, and never again: what the user wants next they say in the chat. Never for a small fix.

A feature is one screen or one request: its title, brief, directions, pick, build and review are its own, and the tab shows one feature at a time. A different screen or a different request is a new feature: `start` it under its own title, even while another is being drawn, built or reviewed; that one goes on as it is. `round` and `add` are only for more ideas on the same screen: never put a second screen in as a round, as the user picks one direction of a feature and the rest of it is set aside. The feature worked on is the one you last started, drew a round or direction for, or whose direction was last picked to build. round, add, stop, `drop stopped` and `tell drawing|latest|all` take --feature with the title of another; without it, stop is for every feature and the others are for the one worked on.

Before `start` or `round`, take a quick look at the project and name in the brief the exact files to work from: the real screen's, the reusable UI components it's made of, and the theme CSS. The designers then import the real ones from the start.
start: one designer per --direction, each drawing its own page from your brief. Give the board everything they need: the screen, who uses it, what it must do, what to keep, and whether the app's shell (its sidebar, its window bar) shows around it or the screen stands alone. --level is how far they may go: 0 the project's own components only (the default), 1 those plus new pieces in their style, 2 a new look. One `start` per feature: to draw more for it, `round` or `add`. --replace throws away one feature, every page of it, and starts this one in its place: the feature of the same title, or --feature's, else the one worked on. The others stay. Only when the user asks to discard it and start over. The tab opens behind the user's chat at once. The designers are not your workers: you don't wait on them.
list: the board as it stands: each feature by its title, which one is worked on, and each of its frames with its agent and pins.
tell: gives the user's change, in your words, to a frame's designer or builder (<frame>), the designers drawing right now (drawing), every direction of the feature's newest round that isn't picked (latest), or its every live designer (all). It reaches them in the middle of their turn. With <frame> or latest, a direction whose designer is gone gets a new one with the change.
look: a frame's picture, to read. It is how you see any page on the board: never `brigadier browser` or `brigadier show` for them, which open tabs in front of the user.
round: new directions for the same screen, with new designers, under the feature's earlier rounds. Those stay as they are, ready to play and build. Pass a brief when the user asks for something the feature's brief doesn't say, and make it whole: the new designers read it in place of the feature's. Pass --level when their words move how far to stray (\"more experimental\" is a level up, \"closer to my app\" one down); without it the level stays.
add: one more direction for the same screen with its own designer, in the feature's newest round. Its brief, whole like a round's, and --level are for that frame alone; without a brief it takes the round's.
round, add and tell work while a build or its review goes on too, until the user finishes that feature's review.
drop: those directions gone, with their designers, comments and pages; `drop stopped`, the feature's every one left stopped or failed. The picked direction and the Built frame stay. A feature with none left goes too.
stop: ends the turn of every agent at work on the board. Pages and their servers stay; a page whole before goes back to that, and the user can Continue the rest.
build: builds that direction instead of the one chosen in its feature, as the board's Build this instead does; two features can be built at once. It stops that feature's earlier builder and reviewer, marks it Chosen and puts its Built frame on the board. Its answer is the new builder's start: run it at once, its brief as it stands.
built: when the user picks a direction to build, you get the build as the user's message, with its builder's brief: start that worker at once, its brief as it stands. The builder runs `brigadier mockup building` first, `brigadier mockup building <address>` with the real screen it changes, and `brigadier mockup built http://localhost:<port>/<page>` once the built screen runs: a reviewer then compares it with the mockup and pins what differs on the board.

The user talks to you on the board: its chat is this chat. While the board is on, criticism of the mockups is answered on the board. Never leave it to edit the real app, start a server of your own or open a browser tab, until the user clicks Build this or asks you to build a direction.

What they ask decides what you do:
- Designers are drawing now, and the user criticises what they see, wants it better made, or corrects the direction: at once `brigadier mockup tell drawing \"<concrete fix>\"`, or `tell <frame>` when they mean one. Turn their words into something to do: what is wrong, what it should be, which real components to use. Never say it waits for the next round, and never let them go on drawing the wrong thing.
- They reject takes that aren't finished and clearly want fresh concepts instead: `drop` those frames first (`drop stopped` when they were stopped), then `round`. Never leave half-drawn frames on the board.
- A question (\"which one do you recommend?\"): answer it yourself, from `list` and `look`. Never tell a designer, so no page is redrawn for it.
- A message that points at elements, [name `selector` in frame]: a note under it says who has it already. Those designers are changing their page, so never pass it on: say in a line what is being changed, or answer its question.
- The rounds before are drawn, and they want another round, fresher ideas, more experimental directions, other concepts for the same screen: `round`, with directions you name yourself from what they said. One extra direction: `add`. Never `start` for that, and never `tell` a finished frame to become the new idea: every finished frame stays.
- They ask for mockups of something else, another screen, part or request, while a feature is on the board: `start` with a title of its own. Never `round`, never --replace.
- A change to a frame they name, with no such note: `tell` that one frame. One to the whole newest round: `tell latest`. Use all only when the user wants every direction changed. A finished frame changes only when the user points at it, comments on it or asks to change it.
- Directions gone: `drop`.
- They pick a direction on a question card or in words, or change their mind to another: run `brigadier mockup build <frame>` at once, and never start a builder without it. Never build it yourself.
Never change a direction's page yourself, even when a change seems slow or missing: `tell` its frame again and wait. Its frame shows Drawing until the change is in; a designer that's gone is started again with it.

The board's designers have commands of their own, in their brief.";

/// The ladder of levels, as a designer reads it: what its page is made of.
fn level(level: u8) -> &'static str {
    match level {
        0 => {
            "Level 0, the project's own design: import and compose its real UI components, icons, theme CSS and tokens. Never make your own copy of a button, input, picker, menu, sidebar, composer or anything else the project has. Only if the project truly has no UI components yet, make a small, clean, restrained set with whatever theme, icons and fonts it does have."
        }
        1 => {
            "Level 1, the project's design plus new ideas: start from its real UI components, icons, theme CSS and tokens, and never copy by hand what it already has. Make new pieces where they help, from the same tokens, type, corners, borders and spacing, so old and new read as one product. If the project has no components or tokens yet, make a small, clean set of your own and keep to it."
        }
        _ => {
            "Level 2, a new look: leave the project's current design behind. Invent one coherent visual language, its type, colours, components and layout, made as well as a product people pay for. Read the app's code for what the screen does and says, not for how it looks. If index.html links the app's theme, drop that link and the classes on <html> and <body> where they hold your look back."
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
    let page = match folder {
        Some(f) => format!(
            "Your page is {f}/index.html, already showing in your frame: the board's dev server serves it, so start none of your own. Write only in {f}, nowhere else in the project."
        ),
        None => "Run `brigadier mockup setup`: it finds the app's UI kit and theme and makes a fixtures folder for your page, kept out of git; write only there. Start the app's dev server with `brigadier preview web -- '<its dev command, on $PORT>'`. As soon as your page loads, show it: `brigadier mockup page <its localhost address>`. With no app in the project, write one standalone .html file and show that.".into(),
    };
    let theme = match lvl {
        0 | 1 => {
            " Keep the theme stylesheet index.html links and the classes on its <html> and <body>: that is the project's real theme, built with your page's own classes too. If it links none, import the project's theme CSS in main.tsx."
        }
        _ => "",
    };
    // How the real parts come in, where the level is made of them.
    let parts = match lvl {
        0 | 1 => {
            " A screen's top container often pulls in live data, a backend or the desktop shell: then import the presentational parts and UI components under it straight from their own files, and give them local state and realistic sample data. An error like `Cannot access … before initialization` means an import brought in the whole app: import the smaller parts instead, never a copy drawn by hand."
        }
        _ => "",
    };
    format!(
        "You are a designer on the Mockups board \"{board}\". Draw one direction, \"{name}\"{why}, as a live page the user sees in the board's frame {frame}. Other designers draw the other directions.

The brief:
{brief}

{level}

Your page: {page} Never commit.

How:
1. Read first, only what this screen needs: the real screen you redesign, the project's reusable UI components and icons, its theme CSS and its index.html. Know what you will import before you draw.
2. Plan the sections: `brigadier mockup plan \"<section>\" \"<section>\" \"<section>\"…`, 3 to 8 of them. They are the parts of one screen, all in sight at once (its nav, its header, its list), never other screens or states stacked below.
3. Build one clean app: index.html loads ./main.tsx, which mounts App.tsx inside the root providers the components need (a TooltipProvider, say), or the same in the project's own framework.{theme} Go section by section, in order: `brigadier mockup section \"<section>\"`, then build it as it should ship, with its real components and content, in small, clean edits that each leave the page working. The user watches it fill in.{parts}
4. Look: after the last section, `brigadier mockup look`, and read the picture it saves as a strict reviewer. Fix every flaw in layout, alignment, spacing, contrast, clipped text or components, and look again after a fix.
5. Finish with `brigadier mockup done`. It checks that every planned section was drawn, that you looked at the page since it was last changed, and that it drew, and keeps its picture. A refusal says why: fix it and run it again.

What good looks like:
- The frame is one screen, {w}×{h}, and your page is that screen: it fills the frame edge to edge and resizes with it, never a small card floating in empty space. What is longer scrolls inside its own part. Show the app's shell (its sidebar, its window bar) only if the brief asks for it around the screen; else draw the screen alone.
- One part leads. The main action is plain to see, and what supports it stays quiet. Use the whole height and width in balance, with no dead areas.
- Real words everywhere, as the product would say them, with believable names, numbers and dates: no filler. The first state is the normal one, with no error or warning banner the brief didn't ask for.
- Controls work: the user plays the page. Menus open, fields take text, choices change what shows, and other states open on a real click.

`brigadier mockup look` is how you see your page. The board tells you when the page breaks, so write no test scripts or browsers of your own, and never use `brigadier browser` or `brigadier show`: they open tabs in front of the user. Leave any dev server running.

The user's changes come to you while you work, from them or through the lead. Each comes before what you are drawing: make it at once, then go on. They name elements as [name `selector` in frame]. A comment pin comes with its number: change the page, then `brigadier mockup resolve <n> \"<what you changed>\"`. After each change `brigadier mockup look`, fix what is off, and run `brigadier mockup done` again.

End each turn with one short plain sentence on what you drew or changed.",
        level = level(lvl)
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
