//! A hidden dev verb for the desktop canvas while the agents behind the board are built:
//! `mockup <session> fill {}` fills the board with fake frames, agents, chat and pins.
//! Gone before the board ships.

use brigadier_core::board::{Board, El, Part, Pin};

fn page(title: &str, tint: &str) -> String {
    let html = format!(
        "<body style='margin:0;font:16px system-ui;background:{tint}'><nav style='padding:24px;background:#0002'>Brigadier</nav><h1 style='padding:24px'>{title}</h1><button id='go' style='margin:24px;padding:12px 20px'>Start</button></body>"
    );
    format!(
        "data:text/html,{}",
        html.replace(' ', "%20").replace('#', "%23")
    )
}

pub(super) fn fill(b: &mut Board, at: u64) {
    if b.title.is_empty() {
        b.title = "Settings page".into();
    }
    let looks = [
        (
            "Calm",
            "Fewer, larger sections",
            "#eef",
            "ready",
            "Done: the page is ready",
        ),
        (
            "Dense",
            "Everything on one screen",
            "#efe",
            "drawing",
            "Drawing the sidebar",
        ),
        (
            "Cards",
            "Each setting a card",
            "#fee",
            "drawing",
            "Starting",
        ),
    ];
    for (i, (name, why, tint, state, line)) in looks.into_iter().enumerate() {
        let id = b.add_direction(name, Some(why.into()), at);
        let wid = format!("w-fake{}", i + 1);
        b.add_agent(
            &wid,
            "designer",
            &id,
            &format!("{name} designer"),
            "fake-model",
        );
        if let Some(a) = b.agent_mut(&wid) {
            (a.state, a.line) = (
                if state == "ready" { "idle" } else { "working" }.into(),
                line.into(),
            );
        }
        if let Some(f) = b.frame_mut(&id) {
            (f.url, f.state, f.drawn, f.of) =
                (page(name, tint), state.into(), 2 + i as u32, Some(5));
            f.step = (state == "drawing").then(|| "Sidebar".into());
        }
        b.say(&wid, vec![Part::Words(format!("{line}."))], at);
    }
    let go = El {
        frame: "f1".into(),
        name: "Start button".into(),
        selector: "#go".into(),
    };
    b.say(
        "you",
        vec![
            Part::Words("Make ".into()),
            Part::El(go.clone()),
            Part::Words(" bigger".into()),
        ],
        at,
    );
    let n = b.next_pin();
    b.pins.push(Pin {
        n,
        frame: "f1".into(),
        x: 40.0,
        y: 160.0,
        el: Some(go),
        text: "Make this the main action".into(),
        kind: "comment".into(),
        state: "open".into(),
    });
}
