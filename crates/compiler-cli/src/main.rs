use std::env;
use std::fs;
use std::io::{self, Read, Write};
use std::process::ExitCode;
use workbench_compiler_core::{
    base64_encode, build_bytes, inspect_bytes, outline, Command, CommandOutput, MAX_BINARY_BYTES,
    MAX_SOURCE_BYTES, TOOLCHAIN_IDENTITY,
};

fn usage() {
    eprintln!(
        "workbench-compiler <command>\n\
         \n  build <app.wat> [-o app.wasm]\n  outline <app.wat>\n  inspect <app.wasm>\n  run-json   (command JSON on stdin)\n  version"
    );
}

fn fail(message: impl Into<String>) -> ExitCode {
    eprintln!("{}", message.into());
    ExitCode::from(2)
}

fn main() -> ExitCode {
    let args: Vec<String> = env::args().skip(1).collect();
    if args.is_empty() {
        usage();
        return ExitCode::from(2);
    }
    match args[0].as_str() {
        "version" => {
            println!("{TOOLCHAIN_IDENTITY}");
            ExitCode::SUCCESS
        }
        "build" => {
            if args.len() < 2 {
                return fail("build requires a source path");
            }
            if let Ok(metadata) = fs::metadata(&args[1]) {
                if metadata.len() > MAX_SOURCE_BYTES as u64 {
                    return fail(format!("{} exceeds the source size limit", args[1]));
                }
            }
            let source = match fs::read_to_string(&args[1]) {
                Ok(s) => s,
                Err(e) => return fail(format!("read {}: {e}", args[1])),
            };
            let (mut output, bytes) = build_bytes(&source);
            if !output.ok {
                for diagnostic in &output.diagnostics {
                    eprintln!(
                        "{}:{:?}:{}: {}",
                        args[1],
                        diagnostic.line,
                        diagnostic.column.map(|c| c.to_string()).unwrap_or_default(),
                        diagnostic.message
                    );
                }
                return ExitCode::FAILURE;
            }
            if let Some(position) = args.iter().position(|a| a == "-o") {
                let Some(path) = args.get(position + 1) else {
                    return fail("-o requires a path");
                };
                if let Err(e) = fs::write(path, bytes) {
                    return fail(format!("write {path}: {e}"));
                }
                println!(
                    "built {path} source={} wasm={} compiler={}",
                    output.source_digest,
                    output.wasm_digest.unwrap_or_default(),
                    output.toolchain
                );
            } else {
                output.artifact_base64 = Some(base64_encode(&bytes));
                println!("{}", serde_json::to_string_pretty(&output).unwrap());
            }
            ExitCode::SUCCESS
        }
        "outline" => {
            if args.len() < 2 {
                return fail("outline requires a source path");
            }
            if let Ok(metadata) = fs::metadata(&args[1]) {
                if metadata.len() > MAX_SOURCE_BYTES as u64 {
                    return fail(format!("{} exceeds the source size limit", args[1]));
                }
            }
            let source = match fs::read_to_string(&args[1]) {
                Ok(s) => s,
                Err(e) => return fail(format!("read {}: {e}", args[1])),
            };
            println!("{}", serde_json::to_string_pretty(&outline(&source)).unwrap());
            ExitCode::SUCCESS
        }
        "inspect" => {
            if args.len() < 2 {
                return fail("inspect requires a Wasm path");
            }
            if let Ok(metadata) = fs::metadata(&args[1]) {
                if metadata.len() > MAX_BINARY_BYTES as u64 {
                    return fail(format!("{} exceeds the binary size limit", args[1]));
                }
            }
            let bytes = match fs::read(&args[1]) {
                Ok(b) => b,
                Err(e) => return fail(format!("read {}: {e}", args[1])),
            };
            match inspect_bytes(&bytes) {
                Ok(info) => {
                    println!("{}", serde_json::to_string_pretty(&info).unwrap());
                    ExitCode::SUCCESS
                }
                Err(diagnostics) => {
                    for d in diagnostics {
                        eprintln!("{}", d.message);
                    }
                    ExitCode::FAILURE
                }
            }
        }
        "run-json" => {
            let mut text = String::new();
            if let Err(e) = io::stdin().read_to_string(&mut text) {
                return fail(format!("read stdin: {e}"));
            }
            let command: Command = match serde_json::from_str(&text) {
                Ok(c) => c,
                Err(e) => return fail(format!("invalid command JSON: {e}")),
            };
            let output: CommandOutput = workbench_compiler_core::run_command(command);
            let _ = io::stdout().write_all(serde_json::to_string(&output).unwrap().as_bytes());
            if output.ok { ExitCode::SUCCESS } else { ExitCode::FAILURE }
        }
        other => {
            usage();
            fail(format!("unknown command `{other}`"))
        }
    }
}
