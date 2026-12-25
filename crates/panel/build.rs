//! Node's functions are the app's own, found when it loads the addon, not at link time. The device
//! screens (src/screens.m) are Objective-C: CoreAnimation and IOSurface are far plainer there. So is
//! Apple's passkey window (src/passkeys.m).

fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rustc-cdylib-link-arg=-Wl,-undefined,dynamic_lookup");
        println!("cargo:rerun-if-changed=src/passkeys.m");
        println!("cargo:rerun-if-changed=src/screens.m");
        println!("cargo:rerun-if-changed=src/scroll.m");
        cc::Build::new()
            .file("src/passkeys.m")
            .file("src/screens.m")
            .file("src/scroll.m")
            .flag("-fobjc-arc")
            .flag("-fmodules")
            .compile("screens");
        for framework in [
            "AppKit",
            "AuthenticationServices",
            "IOSurface",
            "QuartzCore",
            "Security",
        ] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
        println!("cargo:rustc-link-lib=bsm");
    }
}
