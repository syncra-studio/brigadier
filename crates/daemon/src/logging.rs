use std::fs::File;
use std::io::{self, Seek};

pub fn trim(output: &mut File) -> io::Result<()> {
    let meta = output.metadata()?;
    if meta.is_file() && meta.len() >= 5 * 1024 * 1024 {
        output.set_len(0)?;
        // An inherited stderr may not be append-only: reset its shared offset too.
        output.rewind()?;
    }
    Ok(())
}

/// A handle that can cut the daemon's log: Windows can't cut a file through an append-only one.
#[cfg(windows)]
pub fn cutter(path: &std::path::Path) -> io::Result<File> {
    (std::fs::OpenOptions::new().create(true).write(true))
        .truncate(false)
        .open(path)
}

/// The daemon's log for its stderr, cut first when too big. Append-only, so daemons that
/// overlap in a restart each write at its end, not over each other's lines.
#[cfg(windows)]
pub fn open(path: &std::path::Path) -> io::Result<File> {
    trim(&mut cutter(path)?)?;
    (std::fs::OpenOptions::new().create(true).append(true)).open(path)
}

#[cfg(all(test, windows))]
mod tests {
    use std::io::Write;

    #[test]
    fn overlapping_logs_append_and_still_cut() {
        let path = std::env::temp_dir().join(format!("brigadierd-log-{}", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let (mut a, mut b) = (super::open(&path).unwrap(), super::open(&path).unwrap());
        a.write_all(b"a\n").unwrap();
        b.write_all(b"b\n").unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"a\nb\n");
        let mut cutter = super::cutter(&path).unwrap();
        cutter.set_len(5 * 1024 * 1024).unwrap();
        super::trim(&mut cutter).unwrap();
        a.write_all(b"c\n").unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"c\n");
        drop((a, b, cutter));
        std::fs::remove_file(&path).unwrap();
    }
}
