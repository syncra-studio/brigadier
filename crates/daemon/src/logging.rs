use std::fs::File;
use std::io::{self, Seek};

/// Now as ISO 8601, local time, to the millisecond.
#[cfg(unix)]
fn now() -> String {
    let ms = brigadier_frames::log::now_ms();
    let tm = brigadier_core::os::local_time((ms / 1000) as i64);
    format!(
        "{}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}",
        tm.tm_year + 1900,
        tm.tm_mon + 1,
        tm.tm_mday,
        tm.tm_hour,
        tm.tm_min,
        tm.tm_sec,
        ms % 1000
    )
}

/// Starts each line written to stderr, the daemon's and what it starts that writes there, with
/// when, into `log` (stderr as it was); a panic's go straight to `log`, as one may end the process
/// before they're read. Dropping the `Stamped` it gives puts stderr back.
#[cfg(unix)]
pub fn stamp(log: &File) -> io::Result<Stamped> {
    use std::io::{BufRead, Write};
    use std::os::fd::AsRawFd;
    let (lines, into) = io::pipe()?;
    let (mut out, direct) = (log.try_clone()?, log.try_clone()?);
    if unsafe { libc::dup2(into.as_raw_fd(), libc::STDERR_FILENO) } < 0 {
        return Err(io::Error::last_os_error());
    }
    std::panic::set_hook(Box::new(move |info| {
        let thread = std::thread::current();
        let name = thread.name().unwrap_or("<unnamed>");
        let _ = writeln!(&direct, "{} thread '{name}' {info}", now());
    }));
    let (written, done) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        for line in io::BufReader::new(lines).split(b'\n').map_while(Result::ok) {
            let _ = out.write_all(&[format!("{} ", now()).as_bytes(), &line, b"\n"].concat());
        }
        drop(written);
    });
    Ok(Stamped(log.try_clone()?, done))
}

/// Stderr stamped onto the log. Dropped, it puts stderr back on the log and waits for the lines
/// before to be written: a second at most, as something it started may still hold the pipe.
#[cfg(unix)]
pub struct Stamped(File, std::sync::mpsc::Receiver<()>);

#[cfg(unix)]
impl Drop for Stamped {
    fn drop(&mut self) {
        use std::os::fd::AsRawFd;
        if unsafe { libc::dup2(self.0.as_raw_fd(), libc::STDERR_FILENO) } >= 0 {
            let _ = self.1.recv_timeout(std::time::Duration::from_secs(1));
        }
    }
}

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
