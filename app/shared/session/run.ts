import { maskEmails } from "../accounts";

/** Runs a `brigadier` command on the Mac and answers with its reply, a refusal included; each app passes its own. */
export type Runner = (args: string[]) => Promise<Record<string, any>>;

// An account's email in Rust's words is half hidden [D133].
export const failure = (reply: Record<string, any>) => (reply.error === "disconnected" ? "Brigadier isn't running" : maskEmails(plain(String(reply.message ?? reply.error ?? "Refused"))));

export const DISK_FULL = "Your disk is full, so Brigadier couldn’t save this. Free some space and try again.";

/** A raw OS error said for people, the raw text kept on the line below for the notice's chevron [D83, D84]. Numbers are macOS; Linux and Windows equivalents are matched by text where they differ. */
const PLAIN_ERRORS: [RegExp, string][] = [
  [/\(os error (28|69)\)|No space left on device/, DISK_FULL],
  [/Permission denied \(os error 13\)|Access is denied\. \(os error 5\)/, "Brigadier isn't allowed to write there. Check the folder's permissions."],
  [/No such file or directory \(os error 2\)|The system cannot find the (file|path) specified\. \(os error [23]\)/, "That file or folder is gone. It may have been moved or deleted."],
  [/Read-only file system \(os error 30\)/, "That disk is read-only, so Brigadier can't save there."],
  [/Too many open files \(os error 24\)/, "Too many files are open at once. Close some chats or devices and try again."],
  [/Connection refused \(os error (61|111)\)|No connection could be made because the target machine actively refused it\. \(os error 10061\)/, "A Brigadier helper isn't answering. Try again; if it keeps happening, restart Brigadier."],
  [/Operation timed out \(os error (60|110)\)|\(os error 10060\)/, "That took too long. Try again."],
];
export const plain = (raw: string) => {
  const hit = PLAIN_ERRORS.find(([re]) => re.test(raw));
  return hit ? `${hit[1]}\n${raw}` : raw;
};
