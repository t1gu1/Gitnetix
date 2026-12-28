fn main() {
    let mut attributes = tauri_build::Attributes::new();
    // tauri-build links its manifest into the app only, and without it the test executable does not start on Windows
    // (STATUS_ENTRYPOINT_NOT_FOUND): the dialogs need Common Controls 6. Linked here into both, from a copy of its file.
    // See https://github.com/tauri-apps/tauri/issues/13419.
    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
        let manifest = std::path::absolute("windows-app-manifest.xml").unwrap();
        println!("cargo:rerun-if-changed={}", manifest.display());
        println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg=/MANIFESTINPUT:{}", manifest.display());
        attributes = attributes.windows_attributes(tauri_build::WindowsAttributes::new_without_app_manifest());
    }
    tauri_build::try_build(attributes).expect("tauri-build failed");
}
