use std::fs;
use std::path::PathBuf;

fn main() {
    let manifest = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").expect("manifest dir"));
    let lock = manifest.join("../../Cargo.lock");
    println!("cargo:rerun-if-changed={}", lock.display());

    let mut versions = std::collections::BTreeMap::new();
    if let Ok(text) = fs::read_to_string(&lock) {
        let mut name: Option<String> = None;
        for line in text.lines() {
            let line = line.trim();
            if let Some(rest) = line.strip_prefix("name = \"") {
                name = rest.strip_suffix('"').map(str::to_string);
            } else if let Some(rest) = line.strip_prefix("version = \"") {
                if let (Some(n), Some(v)) = (name.take(), rest.strip_suffix('"')) {
                    versions.insert(n, v.to_string());
                }
            }
        }
    }

    let get = |name: &str| versions.get(name).cloned().unwrap_or_else(|| "unknown".into());
    let identity = format!(
        "workbench-compiler/{} wast/{} wasmparser/{}",
        env!("CARGO_PKG_VERSION"),
        get("wast"),
        get("wasmparser")
    );
    let out = PathBuf::from(std::env::var("OUT_DIR").expect("out dir")).join("toolchain.rs");
    fs::write(
        out,
        format!("pub const TOOLCHAIN_IDENTITY: &str = {:?};\n", identity),
    )
    .expect("write toolchain identity");
}
