// What Files and the file viewer show: the shapes Rust sends [D1002]. Data only.
import type { FileList } from "../../../shared/files";

export type { ChangeMarks, FileList, FolderEntry } from "../../../shared/files";

/** The tree's listing: still coming, failed, or listed [D30]. */
export type Listing = { state: "loading" } | { state: "failed"; error: string } | { state: "listed"; list: FileList };

/** A file as Rust read it: `text` null for a binary one, cut short past the size cap; `size` null for a document that is a
 *  folder; `at` its place on this computer; `stamp` new once it's written again. */
export type CheckoutFile = { size: number | null; text: string | null; truncated: boolean; at: string; stamp: string; /** git ignores it. */ ignored?: boolean };

/** A file tab's read: loading, read, gone ("deleted or moved", or never in this session's copy), or failed. */
export type FileRead =
  | { state: "loading" }
  | { state: "read"; file: CheckoutFile }
  | { state: "gone"; carried: boolean }
  | { state: "failed"; error: string };
