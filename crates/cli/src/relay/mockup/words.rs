//! What an agent reads about `brigadier mockup`: its help, and the designer's brief.

/// Agent help text for `brigadier help mockup`.
pub const HELP: &str = "brigadier mockup start \"<brief>\" --title \"<area>\" [--direction \"<name>|<why>\"]… [--level 0|1|2] [--replace [--feature \"<title>\"]]
brigadier mockup [list]
brigadier mockup tell <frame|drawing|latest|all> \"<words>\" [--feature \"<title>\"]
brigadier mockup add \"<name>|<why>\" [\"<brief>\"] [--level 0|1|2] [--feature \"<title>\"]
brigadier mockup round [\"<brief>\"] --direction \"<name>|<why>\"… [--level 0|1|2] [--feature \"<title>\"]
brigadier mockup look <frame>
brigadier mockup drop <frame…|stopped> [--feature \"<title>\"]
brigadier mockup stop [--feature \"<title>\"]
brigadier mockup build <frame>
Designers: brigadier mockup done | page <url|.html> | setup | resolve <n> \"<what>\"
Builders: brigadier mockup building <address or PNG file> | built <address or PNG file>

<frame> is a frame id (f1, f2…) or name.

How Mockups works:
- Start at once — no upfront question card. When the user asks for a look or a big UI change, run `start` with ONE drawing in the app's own style (`--level 0`, default). Pass multiple `--direction` flags only when the user asks for options or multiple directions.
- One tab per app area: each distinct screen or area is its own `start` with a short `--title` (its tab's name). If the user asks for several areas at once, run `start` once per area; the first opens in front and the rest open behind.
- More ideas: draw more directions only when asked (`add` for one, `round` for a new set; when the user clicks More ideas, two pending frames wait for two `add` calls).
- Every user message comes to you, including ones pointing at elements `[name `selector` in frame]`. For a change, pass it on with `brigadier mockup tell <frame> \"<concrete fix>\"` (keeping any named elements). For a question, answer it yourself (using `list` or `look`) without calling `tell` — a question changes no drawing.
- Notifications: you get a one-line notice when each drawing is ready or fails. End your turn without waiting or polling.
- Build: when the user says to build one, run `brigadier mockup build <frame>`. It starts the builder; start none and never build it yourself. A click on Build already did it.
- Inspect with `brigadier mockup look <frame>`; never open mockup pages with `brigadier browser` or `brigadier show`.
- Name the screen's key files and theme CSS in your brief so the designer matches the app's style fast. `--level`: 0 app's style (default), 1 app's style plus new pieces, 2 new look. `--replace` discards one feature and starts over only when asked.";

/// The ladder of levels, as a designer reads it.
fn level(level: u8) -> &'static str {
    match level {
        0 => {
            "Level 0 (app's style): match the project's theme CSS, tokens, typography, and layout. Reuse simple presentational components when easy, or write clean self-contained markup using the same theme classes/tokens — don't pull in heavy app containers, stores, or backend wiring."
        }
        1 => {
            "Level 1 (app's style + new pieces): keep the project's theme CSS and tokens, and add fresh components in the same visual language."
        }
        _ => {
            "Level 2 (new look): invent a fresh, cohesive visual language. Keep what the screen does and says, not its old styling."
        }
    }
}

/// A designer's brief: one direction on the board.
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
            "Edit only in {f}/ (its index.html is already served live on the board; start no server of your own)."
        ),
        None => "Run `brigadier mockup setup`, start the dev server with `brigadier preview web -- '<cmd on $PORT>'`, then run `brigadier mockup page <localhost url>` (or show a standalone .html file if there is no web app).".into(),
    };
    let theme = match lvl {
        0 | 1 => {
            " Keep the theme stylesheet linked in index.html (or import the project's theme CSS)."
        }
        _ => "",
    };
    format!(
        "Draw \"{name}\"{why} for the Mockups board \"{board}\" in frame {frame} ({w}×{h}).

Brief:
{brief}

{level}

Page: {page}{theme} Never commit.

Steps:
1. Briefly check the screen's existing copy/layout and theme CSS so your drawing fits the product.
2. Build the whole screen cleanly in your folder: fill {w}×{h} edge to edge, use real copy (no filler), and make interactive controls work (tabs, menus, inputs, modals). When designing a modal, dialog, menu, popover or sheet, open it on every load regardless of URL query parameters and include a control on the page to reopen it.
3. Run `brigadier mockup done` when finished — it verifies your page is neither broken nor blank and saves the version. Fix any error it reports and run `done` again. (`brigadier mockup look` is optional if you want to inspect a screenshot.)

Never use `brigadier browser` or `brigadier show`. Leave any dev server running.
When a change or comment arrives, update your page (resolving any comment pin with `brigadier mockup resolve <n> \"<what changed>\"`) and run `brigadier mockup done` again.
End your turn with one short plain sentence on what you drew or changed.",
        level = level(lvl)
    )
}

/// What a designer of a later round reads after its brief.
pub(super) fn round(n: u32) -> String {
    format!(
        "\n\nThis is round {n}: draw a fresh direction in your own frame without touching earlier frames."
    )
}
