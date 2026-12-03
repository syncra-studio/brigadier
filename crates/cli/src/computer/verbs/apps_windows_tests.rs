//! apps_windows.rs: telling twins apart.
#[test]
fn one_exe_open_twice_is_twins_and_a_pid_picks_one() {
    let app = |pid, path: &str| super::App {
        path: path.into(),
        pid,
        window: 0,
        name: "Electron".into(),
        app_pid: pid as i32,
    };
    let all = [
        app(7, r"C:\e\electron.exe"),
        app(9, r"C:\e\electron.exe"),
        app(7, r"C:\e\electron.exe"),
    ];
    let by_name = |a: &super::App| super::matches_name(&a.name, &a.path, "electron");
    assert_eq!(super::twins(&all, &by_name), [7, 9]);
    let by_pid = |a: &super::App| 3 * u8::from(a.pid == 9);
    // As find sorts them: the pid's own first.
    let sorted = [app(9, r"C:\e\electron.exe"), app(7, r"C:\e\electron.exe")];
    assert_eq!(super::twins(&sorted, &by_pid), [9]);
    let other = [app(7, r"C:\e\electron.exe"), app(9, r"C:\f\electron.exe")];
    assert_eq!(super::twins(&other, &by_name), [7]);
}
