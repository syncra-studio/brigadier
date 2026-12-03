use super::{Ctl, Snap, covered_at, refusal};
use serde_json::json;

#[test]
fn a_scoped_read_names_its_own_node_not_one_inside() {
    let ctl = |r: &str, role: &str, name: &str| Ctl {
        r: r.into(),
        role: role.into(),
        name: name.into(),
        ..Ctl::default()
    };
    let snap = |outline: &str, ctls: Vec<Ctl>, nodes: usize| Snap {
        outline: outline.into(),
        ctls,
        nodes,
        ..Snap::default()
    };
    let same = snap(
        "- generic\n  - button \"Go\" [focusable=true]",
        vec![ctl("p2:0", "button", "Go")],
        1,
    );
    assert_eq!(
        same.root(("button", "Go")).map(|c| c.r.as_str()),
        Some("p2:0")
    );
    let became = snap(
        "- generic\n  - group \"Go\" [focusable=true]\n    - button \"Go\" [focusable=true]",
        vec![ctl("p2:1", "button", "Go")],
        2,
    );
    assert!(became.root(("button", "Go")).is_none());
    let field = snap(
        "- textbox \"Message input\": hello [editable=\"richtext\"]",
        vec![ctl("p2:0", "textbox", "Message input")],
        1,
    );
    assert!(field.root(("textbox", "Message input")).is_some());
    let twins = snap(
        "- button \"Go\"\n  - button \"Go\"",
        vec![ctl("p2:0", "button", "Go"), ctl("p2:1", "button", "Go")],
        2,
    );
    assert!(twins.root(("button", "Go")).is_none());
    // A button with its label as text in it: the text is in scope, the generic above isn't.
    let labelled = snap(
        "- generic\n  - button \"Go\"\n    - statictext \"Go\"",
        vec![ctl("p2:0", "button", "Go")],
        2,
    );
    assert!(labelled.root(("button", "Go")).is_some());
    // As Cua outlines an input: its editor first, out of document order.
    let input = snap(
        "    - generic [editable=\"plaintext\"]\n- generic\n  - textbox \"Twin field\" [focusable=true]",
        vec![
            ctl("p2:0", "textbox", "Twin field"),
            ctl("p2:1", "generic", ""),
        ],
        2,
    );
    assert!(input.root(("textbox", "Twin field")).is_some());
}

#[test]
fn a_covered_click_gives_its_point_in_either_shape() {
    let helper = json!({"effect": "refused", "error": {"code": "browser_input_trust_unavailable"},
        "summary": "refused (browser_input_trust_unavailable): the ref's trusted input point (250, 275) does not hit the ref's element (another element covers it), so a trusted event would land elsewhere"});
    assert_eq!(
        refusal(&helper).and_then(|r| covered_at(&r)),
        Some((250.0, 275.0))
    );
    let own = json!({"status": "refused", "refusal": {"detail": {"hit_test": "covered", "x": 3.0, "y": 4.0}}});
    assert_eq!(refusal(&own).and_then(|r| covered_at(&r)), Some((3.0, 4.0)));
    let other = json!({"effect": "refused", "error": {"code": "x"}, "summary": "refused: a dialog is open"});
    assert!(refusal(&other).is_some_and(|r| covered_at(&r).is_none()));
    assert!(refusal(&json!({"effect": "clicked"})).is_none());
}
