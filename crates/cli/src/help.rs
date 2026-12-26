//! The CLI's usage, said when a command is missing or wrong.

/// `computer`'s line: Windows asks for no grants.
#[cfg(not(windows))]
macro_rules! computer_usage {
    () => {
        "status|on|off|grant accessibility|screenRecording|test <pid> <window>"
    };
}
#[cfg(windows)]
macro_rules! computer_usage {
    () => {
        "status|on|off"
    };
}

pub const USAGE: &str = concat!("usage: brigadier start <id> [--backend B] (B: fake, the test agent, if none) [--project P] [--scratch] [--local] [--base B] [--cwd D] [--account ID] [--model M] [--effort E] [--fast] [--level L] [--opt K=V] [--text T] [--cid C] [--parts JSON] [--from F] [--carry-tabs] [--overnight] [--home <@home…> --draft JSON [--draft-rev R]]
       brigadier send <id> <text> [--cid C] [--backend B] [--steer] [--from F] [--parts JSON] [--retry-of C] [--draft JSON [--draft-rev R] [--chips <id,…>]] | side <id> <new-id> --text T --cid C [--qid Q]
       brigadier answer <id> <request> allow|allowSession|deny [--reason R] | answer <id> <request> --answers JSON [--from F]
       brigadier status [<id>...|--all] | seen <id> <ms>
       brigadier rename <id> <title> [--preview] [--branch <name|->] | pin <id> [--off] [--at KEY] | place <id> KEY|--off | join <id> <project> | label <id> <name> [--off]
       brigadier draft <@home|@home:P|id> [<json>|\"\" [--base R] [--took <cid,…>] | retry|drop <cid> | adopt <cid> --kind send|queue|start --op JSON --draft JSON [--draft-rev R]] | command <id> <name> | commands <id> [reveal <name>] | commands @home --backend B [--project P]
       brigadier attach <@home|id> add <aid> <name> --backend B (--path P | --data BASE64) [--in IDS] | read <aid> | write <aid> <text> | remove <aid> | list | view <path> | reveal <path> | back <session> <parts JSON|null> [--carry-tabs] (back: @home only)
       brigadier chips <id> [add <chip-json> | drop <chip>… | take <msg> [--in <id>] <chip>… | back <msg> | draft <json|->]
       brigadier tabs <@home|@home:P|id> [open|replace <tab> <kind> [<target>] | url <tab> <url> [<title>] | drive <tab> <url> <driver> | user <tab> | profile <tab> <profile> | ungroup <driver> | fold <driver> <yes|no> | move-group <driver> <to> | file <tab> <path> <line|-> <keep|preview> | keep <tab> | scope <tab> <scope> | select|close|close-others|close-right <tab> | move <tab> <to> | reopen | take <@home…> <tab>…] [--behind]
       brigadier terminal <owner> start|restart <tab> [cols] [rows] [--run <line>] | terminal sweep | shell <session> stop|output <command id> | shell settle | shell wait <session> <command id> [<why>]
       brigadier note <@home|id> [--project P] read <note> [--first] | write <note> <head> <body> [--base R] [--from <note>] | image <note> <name> (--path P | --from <note>/<name> | --data BASE64) | list [--q Q] | pin <note> on|off | rename <note> <name> | move <note> <project|\"\"> | delete <note> | chat <note> <chat> [--new | --open] [--backend B --model M --effort E --project P] | chats
       brigadier rewind <id> <cid> --preview | rewind <id> <cid> --op OP [--restore | --undo]
       brigadier fork <id> --check <cid> | fork <id> --latest | fork <id> <new-id> --at <cid> [--where worktree|chat] [--fingerprint F] [--to B --model M [--effort E] [--fast]]
       brigadier stop <id> | recover <id> | archive <id>... [--check] | restore <id> | delete <id>... --check | delete <id> [--branch keep|delete] [--delete-in <repo>]... | owner <id> | up <id>... | quit
       brigadier jobs <id> history | servers | stop <pid> <start_us> [--copy <data>]
       brigadier workers <id> [stop [<wid>...] | pause|resume <wid>] | peers <id> send <mid> | mockup <id> [<verb> <json>]
       brigadier level <id> [ask|auto|full] [--op OP] | overnight <id> on|off [--op OP] | queue <id> add <text> --qid Q [--at N] [--retry-of C] [--from F] [--origin O] [--parts JSON] [--to W | --shell] [--edited] [--draft JSON [--draft-rev R] [--chips <id,…>]] | move <qid> <to> | remove|edit <qid> | steer <qid> [--stops N] | restore | resume | background <command id>
       brigadier read <id> [--follow] [--hash] [--tail N] | audit <id> [--recall] [--json] [--handoff]
       brigadier git <id>|--project P [--watch]
       brigadier source <id> | source --project P [review <scope> | review-file <scope> <path> [<from>] | review-file last <before> <after> <path> [<from>] | file <path> | image <path>]
       brigadier source <id>|--project P truth | status | source <id> restore-checkout | use-branch | switch-back | update
       brigadier source <id> files [<repo>...] | folder <path> | find <query> | reveal [<path>] | since | repos
       brigadier source <id>|--project P branches | switch <branch> [--remote] | create <name> [--from <ref>]
       brigadier browser <session|-|@home> profiles list|create|rename|recolour|move|make-default|delete-mark|forget|session-pick|site-pick|tab-pick|resolve ... [--json]
       brigadier browser <session|-|@home> imports sources|origins|read|place | certs trust|clear | permissions list|set|import|clear | dates record|since|clear [--profile ID | --tab T] [--json] | browser answer <call> <json> | browser <session> paused <tab> true|false [<agent>]
       brigadier computer ", computer_usage!(), "
       brigadier voice status|get|remove|transcribe <base64 clip>
       brigadier mods [list | install <id> ['<scope>'] | add '<json>' | set <id> '<json>' | remove <id> | reveal <id>]
       brigadier panel [width <px> | <session|@home…> [open on|off] [cards <summary,plan,files>|none] [device on|off] [view summary|plan|files|device]] | pins [add '<json>' | remove <id> | order <id>...]
       brigadier host <id> view <n|owner/name#n> [kept] | host <id> files <n|owner/name#n> [kept] | host <id> list | host <id> search <query>... [--kept] [--after <cursor>] | host <id> runs <query>... [--kept] | host <id> run <run> [kept] | host <id> job-log <job> | host <id> rerun <run> <all|failed> | host <id> sides <n|owner/name#n> <path> | host <id> project <owner/name> | host <id> base (<id>: a session or a project)
       brigadier host <id>|@ (@: the Code Review page; ref = host/owner/name#n; (in): --text T, else stdin) view|files <ref> [kept] | search <query>... [--as <login>] (@ only) | scopes (@ only) | users <ref> <text> | stack|generated <ref> | comment <ref> (in) | comment-edit <ref> <node> (in) | comment-delete <ref> <node> | react <ref> <node> <content> on|off | edit <ref> --title T | --body (in) | reply <ref> <thread> (in) | resolve|unresolve <ref> <thread> | viewed|unviewed <ref> <path> | pending <ref> <path> <line> LEFT|RIGHT [<start>] (in) | review <ref> approve|comment|changes (in) | review-discard <ref>
       brigadier host <id>|@ reviewers <ref> add|remove|rerequest <login|org/team>... | merge <ref> squash|merge|rebase --head <sha> | automerge <ref> on <method> | off | close|reopen|draft|ready <ref> | host <session> create [--branch NEW] [--commit] [--title T] [--message M] [--draft] [--base B] [--head H] | attach|detach <ref> | compare <base> <head>
       brigadier offer <session> <id> accept|retry|decline|cancel|undo [--fields <json>] | offer <session> raise <feature> [<target>]
       brigadier draw answer <session> <id> '<json values>' [--cid C] | draw skip <session> <id> [--cid C] | draw failed <session> <id> <rev> <error>
       brigadier index [--cold] | transcript <id> | thread <id> | title <text> [--parts P] [--session <id>]
       brigadier awake [off|work|always|lid|lid-setup|lid-seen AT] | storage [build|worktrees|temp|history|browser|programs | free build|left ID]
       brigadier settings [KEY VALUE | chat-layout bubbles|stacked | agent NAME on|off | apps NAME on|off | agent-path NAME PATH | model NAME ID on|off | star NAME ID on|off]
       brigadier models [--session S | --project P | --cwd D] [--fresh] [--all] | set <session> --agent B --model M [--effort E] [--fast] --op OP
       brigadier routing [--json | set <json> | news <job> back|ok|take|dismiss|undo | results | resume <wid> | answer <wid> <request> <choice>]
       brigadier plugins [add '<json>' | install <id> '<scope>' [client_id] | sync | ask | set <key> '<json>' | remove <key> | show|reveal|through <key> | signin|wait|cancel|signout <key> | browse server|skill <query>]
       brigadier agents [<agent>] [--cwd D] [--cached] | agents test <agent> | forges [github|gitlab sign-in|close | bitbucket sign-in --email E [--token T] | sign-out [--account A] | bkt-sign-in | close] | setup <agent> install|sign-in|update|close|code <code> [--account <id>] [--cols N] [--rows N]
       brigadier feedback account|sign-in [wait|cancel]|write NOTE|file REPORTS | profile [--name N] [--intro] [--done] [--tour] [--replay] [--git-writer JSON|null] (null: choose the first available writer again) | projects [--check P | add P [--id I] [--name N] | rename I N | set I [--name N] [--folder P] [--trusted true|false] [--setup S] [--background S] [--setup-minutes N] [--include LINES] [--branch-prefix PREFIX] [--github-account LOGIN] [--default-agent JSON] [--default-model JSON] [--work-in worktree|local|existing:PATH] [--browser-profile ID] [--icon tag:N|emoji:E|image:P] (empty: follow its space's GitHub account or browser profile, else the default, or restore the default icon) | pin I [--off] [--at MS] | sidebar I [--off] | order I... | accounts I | reveal I | remove I [--check]]
       brigadier projects branches I | icon I | drop-branches <repo> <branch>... | put-branches <repo> <branch>=<commit>... | find | inspect <path> | clone <url|owner/name> --to <dest> [--github [--account <login>]] --id <id> | init <dest> [--here] --id <id> | github | warm
       brigadier accounts [add <agent> [--name N] [--cols N] [--rows N] | link <agent> <folder> | remove <id> | use <agent> <id> | rename <agent> <id> <name>]
       brigadier switching [--agent A --auto on|off] [--agents on|off]
       brigadier switch <id> [--account A] [--auto] [--agent B] | rebirth <id> [--go-on] | reconnect <id> [--now]");
