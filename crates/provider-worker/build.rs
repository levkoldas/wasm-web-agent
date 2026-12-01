#[macro_use]
#[path = "src/contract.rs"]
mod contract;

use serde_json::{json, Value};
use std::{env, fmt::Write, fs, path::PathBuf};

fn main() {
    if env::var_os("CARGO_CFG_TARGET_ARCH").is_some_and(|arch| arch == "wasm32") {
        // The policy only uses numeric parameters and has no linear stack.
        println!("cargo:rustc-link-arg-cdylib=-zstack-size=0");
        println!("cargo:rustc-link-arg-cdylib=--global-base=0");
    }
    const PRESETS: &str = "../../bridge/src/providers/presets.json";
    println!("cargo:rerun-if-changed={PRESETS}");
    println!("cargo:rerun-if-changed=src/contract.rs");
    let presets: Value = serde_json::from_str(&fs::read_to_string(PRESETS).unwrap()).unwrap();

    let mut manifest = String::new();
    macro_rules! write_constants {
        ($($name:ident = $value:literal),* $(,)?) => {
            $(writeln!(manifest, "export const {} = {};", stringify!($name), $value).unwrap();)*
        };
    }
    macro_rules! write_rejections {
        ($($name:ident = $value:literal => $status:literal, $message:literal;)*) => {
            write_constants! { $($name = $value,)* }
            manifest.push_str("export const REJECTIONS = {\n");
            $(writeln!(manifest, "[{}]: [{}, {}],", stringify!($name), $status, json!($message)).unwrap();)*
            manifest.push_str("};\n");
        };
    }
    constants!(write_constants);
    rejections!(write_rejections);

    manifest.push_str("export const HEALTH_PATH = \"/healthz\";\n");
    manifest.push_str(
        "export const ROUTES = {\n  __proto__: null,\n  [HEALTH_PATH]: [HEALTH_ROUTE],\n",
    );
    for (id, preset) in presets.as_object().unwrap() {
        assert_eq!(preset["id"], id.as_str());
        let base = preset["baseUrl"].as_str().unwrap();
        if base.starts_with("http://127.0.0.1:") {
            continue;
        }
        assert!(base.starts_with("https://") && preset["requiresKey"] == true);
        let default_models = format!("{base}/models");
        let models = preset["modelsUrl"].as_str().unwrap_or(&default_models);
        assert!(models.starts_with("https://"));
        let operation = match preset["api"].as_str().unwrap() {
            "responses" => "responses",
            "chat" => "chat/completions",
            api => panic!("Unknown provider API {api}"),
        };
        let rule = match id.as_str() {
            "opencode" => "OPTIONAL_SESSION",
            "opencode-go" => "REQUIRED_SESSION",
            _ => "CHAT",
        };
        writeln!(
            manifest,
            "{}: [MODELS, {}],\n{}: [{rule}, {}],",
            json!(format!("/{id}/models")),
            json!(models),
            json!(format!("/{id}/{operation}")),
            json!(format!("{base}/{operation}")),
        )
        .unwrap();
    }
    manifest.push_str("};\n");
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    fs::write(out.join("manifest.mjs"), manifest).unwrap();
}
