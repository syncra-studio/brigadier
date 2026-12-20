//! What an agent reads about `brigadier mockup`.

/// From the fixtures folder to a posted set.
pub(super) const STEPS: &str = "Next:
1. Start the app's dev server: `brigadier preview web -- '<its dev command, on $PORT>'`.
2. Build each option as a page in the fixtures folder that mounts the app's real components, with its real theme, fonts, icons and providers. Use made-up data, never a redrawn copy of a component. Where the router needs a file of its own, add a route that imports the page, and don't commit it.
3. Open the real app's closest screen and your page side by side in `brigadier browser`, and take a screenshot of both. Fix every difference you didn't mean: colors, fonts, spacing, components.
4. Post the pages' localhost URLs: `brigadier mockup --title \"<name>\" --option \"<name>|<why>|http://localhost:<port>/<page>\"…`. Leave the server running.";

/// Agent help text for `brigadier help mockup`.
pub const HELP: &str = "brigadier mockup setup [--dir <app folder>] [--json]
brigadier mockup --title \"<short name>\" --option \"<name>|<why>|<localhost URL or file>\"… [--viewport desktop|mobile] [--recommended A] [--fixtures <folder>] [--standalone] [--replace <id>] [--json]
brigadier mockup --title \"<short name>\" --file <file> [--name \"<name>\"] [--why \"<line>\"] [--viewport desktop|mobile] [--standalone] [--json]
brigadier mockup list [--json]

Shows 1 to 6 mockup options inline in the chat and in a Preview/Compare tab. In a project that has an app, each option is a live page of that app's real components on its dev server, so it looks like the app because it is the app.

How to draw one:
1. `brigadier mockup setup` finds the app's UI kit and theme and makes its mockup-fixtures folder, kept out of git. With Tailwind 4 it also writes mockup.css there: the app's theme plus `@source \"./\";`, without which your pages' classes are missing. Import it in each page. --dir names the app's folder when it isn't found.
2. `brigadier preview web -- '<the app's dev command, on $PORT>'` starts its dev server.
3. Build each option as a page in that folder that mounts the app's real components, with its real theme, fonts, icons and providers. Use made-up data, never a redrawn copy of a component.
4. Open the real app's closest screen and your page side by side in `brigadier browser`, and take a screenshot of both. Fix every difference you didn't mean: tokens, fonts, spacing, components. Post only once they match.
5. Post the localhost URLs with `brigadier mockup`. Leave the server running. Once its tabs are closed, a worker's server stops if the user picked an option or the chat has a set at least 65 minutes newer. Each option is also kept as a picture for when the server stops.

What is refused:
- An .html file where the project has a UI kit. --standalone lets it through, only for a greenfield screen or when the user asked for a new look that leaves the app's design behind.
- A page that is blank, fails to load or shows an error overlay, and a PNG that is one color. Fix the page and post again. Other console errors are only warnings.
- A web address that isn't http(s)://localhost, 127.0.0.1 or [::1].

With no app to draw on, an option may be a .html file (no network) or an image (.png, .jpg, .webp, .gif, .svg). The stylesheets, scripts, images and fonts beside an .html option go with it, so it may load them by name.

--replace <id> redraws a set already posted, in place under its id (`brigadier mockup list` has them), instead of posting a new one.

When to use:
- When the user asks for mockups or options (or uses /mockup): draw 2-3 that truly differ. A lead gives them to one worker.
- On a big new screen or major redesign: ask first with your normal question tool (\"Sketch 2-3 options first\" vs \"Just build it\").
- Never for small fixes or routine features in an existing design: build those directly and preview with `brigadier show <url>`.

Each --option takes \"<name>|<why>|<URL or path>\" (or \"<name>|<URL or path>\" or \"<URL or path>\"). Post each set as soon as it is ready. Don't hold finished sets back to show several at once.

The user annotates with numbered pins or replies in chat; then either post a revised mockup or build the chosen option into the real app from its page or file.";
