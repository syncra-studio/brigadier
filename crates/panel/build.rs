//! Node's functions are the app's own, found when it loads the addon, not at link time. The device
//! screens (src/screens.m) are Objective-C: CoreAnimation and IOSurface are far plainer there.

fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rustc-cdylib-link-arg=-Wl,-undefined,dynamic_lookup");
        println!("cargo:rerun-if-changed=src/screens.m");
        cc::Build::new()
            .file("src/screens.m")
            .flag("-fobjc-arc")
            .flag("-fmodules")
            .compile("screens");
        for framework in ["AppKit", "QuartzCore", "IOSurface"] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
        println!("cargo:rustc-link-lib=bsm");
    }
}
