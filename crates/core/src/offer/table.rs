//! The table itself.

use super::{Feature, Field};

const ANYWHERE: fn(&str) -> Option<&'static str> = |_| None;

const fn field(key: &'static str, label: &'static str, kind: &'static str) -> Field {
    Field {
        key,
        label,
        kind,
        value: "",
        hint: "",
        options: &[],
        optional: false,
        only: ("", &[]),
    }
}

const SETUP: Feature = Feature {
    id: "",
    title: "",
    explain: "",
    setup: true,
    when: "",
    target: "",
    cannot: ANYWHERE,
    fields: &[],
    steps: &[],
    accept: "Turn on",
    done: "Ready",
    undo: "",
    keeps: "",
};
const SUGGESTION: Feature = Feature {
    setup: false,
    undo: "Undo",
    ..SETUP
};

pub static FEATURES: &[Feature] = &[
    Feature {
        id: "computer",
        title: "Turn on computer use",
        explain: "Agents can see and use the apps on this computer, in the background.",
        when: "a desktop app must be clicked, typed in or checked",
        cannot: |_| {
            cfg!(target_os = "linux").then_some("Computer use needs a Mac or a Windows computer.")
        },
        steps: &[
            ("computer-on", "Turn on computer use"),
            ("computer-helper", "Get the helper app"),
            ("accessibility", "Allow Accessibility"),
            ("screenRecording", "Allow Screen Recording"),
        ],
        undo: "Turn off",
        keeps: "The helper app and the permissions you gave it stay.",
        ..SETUP
    },
    Feature {
        id: "sim",
        title: "Set up {}",
        explain: "Agents can run your app on a phone or tablet drawn on this computer.",
        when: "a phone app must be run, tapped or checked",
        target: "ios|android",
        cannot: |t| {
            (t == "ios" && !cfg!(all(target_os = "macos", target_arch = "aarch64")))
                .then_some("iPhone simulators need a Mac with Apple silicon.")
        },
        steps: &[
            ("sim-on", "Turn on Simulators"),
            ("sim-helper", "Get the simulator helper"),
            ("xcode", "Install Xcode"),
            ("ios", "Get the iPhone simulator"),
            ("jdk", "Get Java for Android"),
            ("android", "Get the Android emulator"),
        ],
        accept: "Set up",
        undo: "Turn off",
        keeps: "What was downloaded stays, ready for next time.",
        ..SETUP
    },
    Feature {
        id: "browser",
        title: "Let agents use Brigadier's browser",
        explain: "Agents open, read and check web pages in a tab beside the chat.",
        when: "a page must be read, clicked or checked and you have only the user's default browser",
        steps: &[("browser-on", "Use Brigadier's browser")],
        undo: "Undo",
        ..SETUP
    },
    Feature {
        id: "browser-links",
        title: "Open web links in Brigadier's browser",
        explain: "Links in answers, search results and pull requests open in a tab beside the chat.",
        when: "the user wants web links from the chat beside it, and theirs open in another browser",
        steps: &[("links-on", "Open web links here")],
        undo: "Undo",
        ..SETUP
    },
    Feature {
        id: "browser-local",
        title: "Open local pages in Brigadier's browser",
        explain: "Sites running on this computer, such as a preview, open in a tab beside the chat.",
        when: "the user wants the site you run beside the chat, and local pages open in another browser",
        steps: &[("local-on", "Open local pages here")],
        undo: "Undo",
        ..SETUP
    },
    Feature {
        id: "browser-import",
        title: "Bring your sign-ins into Brigadier's browser",
        explain: "Pick a browser, and the sites you're signed in to there work here too.",
        when: "a page in your tab needs the user's own sign-in",
        steps: &[("browser-import", "Pick what to bring")],
        accept: "Choose",
        ..SETUP
    },
    Feature {
        id: "github",
        title: "Connect GitHub",
        explain: "Brigadier signs in through GitHub's own page, and never sees your password.",
        when: "pull requests, issues or private repos on GitHub",
        steps: &[("github", "Sign in to GitHub")],
        accept: "Connect",
        done: "Connected",
        ..SETUP
    },
    Feature {
        id: "gitlab",
        title: "Connect GitLab",
        explain: "Brigadier signs in through GitLab's own page, and never sees your password.",
        when: "merge requests or private repos on GitLab",
        steps: &[("gitlab", "Sign in to GitLab")],
        accept: "Connect",
        done: "Connected",
        ..SETUP
    },
    Feature {
        id: "bitbucket",
        title: "Connect Bitbucket",
        explain: "The token stays in this computer's safe storage. Agents never see it.",
        when: "pull requests or private repos on Bitbucket",
        fields: &[
            field("email", "Atlassian email", "text"),
            Field {
                hint: "Make one at id.atlassian.com, under Security, API tokens, with scopes for Bitbucket.",
                ..field("token", "API token", "secret")
            },
        ],
        steps: &[("bitbucket", "Check the token")],
        accept: "Connect",
        undo: "Disconnect",
        keeps: "The token itself stays in your Atlassian account.",
        done: "Connected",
        ..SETUP
    },
    Feature {
        id: "mcp",
        title: "Sign in to {}",
        explain: "You sign in on its own page. Agents then use its tools, never your password.",
        when: "a server or extension you have says it needs sign-in, or the task needs one that's off",
        target: "<server>",
        steps: &[("mcp-on", "Turn it on"), ("mcp", "Sign in")],
        accept: "Sign in",
        undo: "Sign out",
        ..SETUP
    },
    Feature {
        id: "extension",
        title: "Add {}",
        explain: "It's added to every chat, for every agent.",
        when: "an extension from the catalog does what the task needs",
        target: "<extension>",
        steps: &[("install", "Add it"), ("extension-sign-in", "Sign in")],
        accept: "Add",
        undo: "Remove",
        ..SETUP
    },
    Feature {
        id: "connectors",
        title: "Let agents use your account's connectors",
        explain: "The services you connected in your agents' own accounts work in Brigadier's chats.",
        when: "the user means a service they connected in an agent's own account",
        steps: &[("connectors-on", "Turn on account connectors")],
        undo: "Turn off",
        ..SETUP
    },
    Feature {
        id: "awake",
        title: "Keep this computer awake",
        explain: "Long work goes on while you're away.",
        when: "work will run long and the user is leaving, or sleep cut it short",
        fields: &[Field {
            value: "work",
            options: &[("work", "While agents work"), ("always", "Always")],
            ..field("mode", "When", "choice")
        }],
        steps: &[("awake-on", "Keep it awake")],
        undo: "Undo",
        ..SETUP
    },
    Feature {
        id: "dictation",
        title: "Turn on dictation",
        explain: "Speak instead of typing. Your voice never leaves this computer.",
        when: "the user wants to talk instead of type",
        steps: &[
            ("dictation-on", "Turn on dictation"),
            ("dictation-model", "Get the speech model"),
        ],
        undo: "Turn off",
        keeps: "The speech model stays, ready for next time.",
        ..SETUP
    },
    Feature {
        id: "mockups",
        title: "Turn on Mockups",
        explain: "Agents draw a few looks side by side, and you pick one.",
        when: "the user should choose a look before it's built",
        steps: &[("mockups-on", "Turn on Mockups")],
        undo: "Turn off",
        keeps: "Mockups already drawn stay.",
        ..SETUP
    },
    Feature {
        id: "phone",
        title: "Pair your phone",
        explain: "See your chats and answer agents from your iPhone. It's private between the two.",
        when: "the user wants to follow or answer chats away from this computer",
        steps: &[
            ("phone-on", "Turn on phone connections"),
            ("phone-pair", "Scan the code with your phone"),
        ],
        accept: "Pair",
        ..SETUP
    },
    Feature {
        id: "overnight",
        title: "Let this chat work overnight",
        explain: "The agent plans with you first, then works while you're away and leaves a report.",
        when: "the user is leaving and wants long work to go on without them",
        steps: &[("overnight-on", "Turn on Overnight")],
        undo: "Turn off",
        ..SETUP
    },
    Feature {
        id: "schedule",
        title: "Do this on a schedule",
        explain: "Each run starts by itself and shows up under Scheduled.",
        when: "the user wants something done again, or at a later time",
        fields: &[
            field("name", "Name", "text"),
            Field {
                value: "weekdays",
                options: &[
                    ("daily", "Every day"),
                    ("weekdays", "Weekdays"),
                    ("weekly", "Some days"),
                    ("monthly", "Every month"),
                    ("hourly", "Every hour"),
                    ("once", "Once"),
                ],
                ..field("repeat", "How often", "choice")
            },
            Field {
                only: ("repeat", &["weekly"]),
                ..field("days", "Days", "days")
            },
            Field {
                value: "1",
                hint: "1 to 28",
                only: ("repeat", &["monthly"]),
                ..field("day", "Day of the month", "text")
            },
            Field {
                only: ("repeat", &["once"]),
                ..field("date", "Date", "date")
            },
            Field {
                value: "0",
                hint: "0 to 59",
                only: ("repeat", &["hourly"]),
                ..field("minute", "Minutes past", "text")
            },
            Field {
                value: "09:00",
                only: (
                    "repeat",
                    &["daily", "weekdays", "weekly", "monthly", "once"],
                ),
                ..field("time", "Time", "time")
            },
            field("task", "What each run does", "long"),
        ],
        accept: "Schedule",
        keeps: "Chats it already ran stay.",
        ..SUGGESTION
    },
    Feature {
        id: "pin",
        title: "Keep {} at hand",
        explain: "It goes to Favorites, at the top of the sidebar.",
        when: "the user comes back to the same page again and again",
        target: "<url>",
        fields: &[field("name", "Name", "text")],
        accept: "Add to Favorites",
        ..SUGGESTION
    },
    Feature {
        id: "peek",
        title: "Look at {}",
        explain: "It floats over the app. Close it and you're back where you were.",
        when: "one quick look at a page would help and a tab is too much",
        target: "<url>",
        accept: "Open",
        undo: "",
        ..SUGGESTION
    },
    Feature {
        id: "folder",
        title: "Follow your pull requests",
        explain: "A folder in the sidebar that keeps itself up to date.",
        when: "the user keeps asking about their open pull requests",
        fields: &[Field {
            value: "Pull requests",
            ..field("name", "Name", "text")
        }],
        accept: "Add folder",
        ..SUGGESTION
    },
    Feature {
        id: "note",
        title: "Keep this as a note",
        explain: "It goes to this project's notes, where every chat can read it.",
        when: "the talk made something worth keeping, such as a decision or a list",
        fields: &[
            field("title", "Title", "text"),
            field("text", "Note", "long"),
        ],
        accept: "Save note",
        ..SUGGESTION
    },
];
