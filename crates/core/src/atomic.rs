//! Replaces one whole file, with each concurrent writer owning its own temporary file.

use std::fs;
use std::io::{self, Write};
use std::path::Path;

pub fn write_atomic(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let tmp = path.with_file_name(format!(".{}.tmp", crate::adapters::uuid()));
    let mut file = fs::File::create_new(&tmp)?;
    let wrote = file.write_all(bytes);
    drop(file);
    let done = wrote.and_then(|()| crate::os::trash::rename_with_retry(&tmp, path));
    if done.is_err() {
        let _ = fs::remove_file(tmp);
    }
    done
}
