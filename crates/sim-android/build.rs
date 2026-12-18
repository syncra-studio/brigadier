// The emulator's own proto (Apache-2.0, from the SDK's emulator/lib), compiled without protoc.
fn main() -> Result<(), Box<dyn std::error::Error>> {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=src/surface.m");
        println!("cargo:rerun-if-changed=src/record.m");
        cc::Build::new()
            .file("src/surface.m")
            .file("src/record.m")
            .flag("-fobjc-arc")
            .compile("android_surface");
        for framework in [
            "Accelerate",
            "AVFoundation",
            "CoreMedia",
            "CoreVideo",
            "Foundation",
            "IOSurface",
        ] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
    }
    println!("cargo:rerun-if-changed=proto");
    let fds = protox::compile(["emulator_controller.proto"], ["proto"])?;
    tonic_prost_build::configure()
        .build_server(false)
        .compile_fds(fds)?;
    Ok(())
}
