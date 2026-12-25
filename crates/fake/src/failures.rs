//! The fake agent's failed turns: at a usage limit, and API errors in each CLI's own lines.

use super::{emit, now};
use serde_json::json;

/// A turn at its usage limit, resetting in `secs`: when, as some CLIs say, the time its own message names.
pub(super) fn limit(secs: u64) {
    limit_at(now() + secs * 1000);
}

/// A turn at its usage limit, resetting at `at` (ms).
pub(super) fn limit_at(at: u64) {
    let secs = at.saturating_sub(now()) / 1000;
    let message = format!("rate limited, try again in {secs}s");
    emit(json!({"t": "error", "code": 429, "message": message, "resets": at}));
    emit(json!({"t": "done", "ok": false}));
}

/// A turn at its usage limit its CLI gives no time for [D74, D182].
pub(super) fn bare_limit() {
    emit(json!({"t": "error", "code": 429, "message": "rate limited"}));
    emit(json!({"t": "done", "ok": false}));
}

/// A turn failing as each agent's CLI reports an API error, in its own lines, through its own
/// parser (the fake's `as`): Claude's API error message and failed result, for no connection or a
/// bad request; Codex's failed turn; OpenCode's failed execution.
pub(super) fn api_error(shape: &str) {
    let dns = "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)";
    let bad = r#"API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"messages.1.content.0: unexpected tool_use_id"}}"#;
    let claude = |error: &str, text: &str| {
        let said = json!({"type": "assistant", "parent_tool_use_id": null, "error": error,
            "message": {"model": "<synthetic>", "content": [{"type": "text", "text": text}]}});
        let ended = json!({"type": "result", "subtype": "success", "is_error": true, "result": text, "usage": {}});
        vec![said, ended]
    };
    let lines = match shape {
        "codex" => vec![
            json!({"method": "turn/completed", "params": {"turn": {"id": "t1", "status": "failed",
            "error": {"message": "stream disconnected before completion: error sending request for url (https://api.openai.com/v1/responses)",
                      "codexErrorInfo": "responseStreamDisconnected"}}}}),
        ],
        "opencode" => vec![json!({"type": "session.execution.failed", "data": {"error":
            {"type": "provider.transport", "message": "Unable to connect. Is the computer able to access the url?"}}})],
        "claude-other" => claude("invalid_request", bad),
        // A subscription that ended, in its CLI's own words.
        "claude-plan" => claude(
            "oauth_org_not_allowed",
            "Claude Code can't use your Claude subscription, usually because your plan has ended or a payment is past due · Pay or renew at https://claude.ai/settings/billing (if you just paid, try again shortly)",
        ),
        _ => claude("server_error", dns),
    };
    let backend = shape.split('-').next().unwrap_or("claude");
    for line in lines {
        emit(json!({"t": "as", "backend": backend, "line": line.to_string()}));
    }
}
