//! `brigadier mcp` lines as their server's tool rows [D215].

#[test]
fn a_tools_list_is_a_row_of_its_server() {
    let row = |c: &str| brigadier_frames::commands::relay_call(c);
    assert_eq!(
        row("brigadier mcp tools 'claude.ai Slack'"),
        Some(("claude.ai Slack".into(), "tools".into(), "{}".into()))
    );
    assert_eq!(
        row("/x/brigadier mcp tools pen t 2>&1"),
        Some(("pen".into(), "tools".into(), "t".into()))
    );
    assert_eq!(
        row("brigadier mcp call pen get '{\"a\":1}'"),
        Some(("pen".into(), "get".into(), r#"{"a":1}"#.into()))
    );
    assert_eq!(row("brigadier mcp list"), None);
}
