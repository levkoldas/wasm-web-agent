//! Authoritative WAT toolchain for Wasm Workbench.
//!
//! The same crate powers the browser compiler Wasm service and the native
//! development CLI. Assembly and validation are performed by `wast` and
//! `wasmparser`; source outlines and structural string edits use a real WAT
//! lexer over byte spans rather than regular expressions.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::borrow::Cow;
use std::collections::BTreeSet;
use wasmparser::{ExternalKind, Imports, Payload, TypeRef, ValType};

mod toolchain {
    include!(concat!(env!("OUT_DIR"), "/toolchain.rs"));
}
pub use toolchain::TOOLCHAIN_IDENTITY;

pub const HOST_MODULE: &str = "workbench.host";
pub const MAX_SOURCE_BYTES: usize = 8 * 1024 * 1024;
pub const MAX_BINARY_BYTES: usize = 16 * 1024 * 1024;
pub const MAX_MEMORY_PAGES: u64 = 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Diagnostic {
    pub severity: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub column: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub offset: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub length: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
}

impl Diagnostic {
    pub fn error(message: impl Into<String>) -> Self {
        Self {
            severity: "error".into(),
            message: message.into(),
            line: None,
            column: None,
            offset: None,
            length: None,
            code: None,
        }
    }

    pub fn warning(message: impl Into<String>) -> Self {
        Self {
            severity: "warning".into(),
            message: message.into(),
            line: None,
            column: None,
            offset: None,
            length: None,
            code: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ImportInfo {
    pub module: String,
    pub name: String,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub signature: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ExportInfo {
    pub name: String,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub signature: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MemoryInfo {
    pub initial: u64,
    pub maximum: Option<u64>,
    pub shared: bool,
    pub memory64: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ModuleInfo {
    pub digest: String,
    pub byte_len: usize,
    pub imports: Vec<ImportInfo>,
    pub exports: Vec<ExportInfo>,
    pub memories: Vec<MemoryInfo>,
    pub functions: usize,
    pub globals: usize,
    pub data_bytes: usize,
    pub has_start: bool,
    pub features: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildRequest {
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildOutput {
    pub ok: bool,
    pub stage: String,
    pub diagnostics: Vec<Diagnostic>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub artifact_base64: Option<String>,
    pub source_digest: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wasm_digest: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub module: Option<ModuleInfo>,
    pub toolchain: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutlineEntry {
    pub kind: String,
    pub name: String,
    pub start_byte: usize,
    pub end_byte: usize,
    pub line: u32,
    pub preview: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "command", rename_all = "camelCase")]
pub enum Command {
    Build { source: String },
    Outline { source: String },
    SetString { source: String, segment: String, text: String },
    Inspect { artifact_base64: String },
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CommandOutput {
    pub ok: bool,
    pub diagnostics: Vec<Diagnostic>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub build: Option<BuildOutput>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outline: Option<Vec<OutlineEntry>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub module: Option<ModuleInfo>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub toolchain: Option<String>,
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let mut out = String::with_capacity(71);
    out.push_str("sha256:");
    for byte in hasher.finalize() {
        out.push(HEX[(byte >> 4) as usize] as char);
        out.push(HEX[(byte & 0x0f) as usize] as char);
    }
    out
}

pub fn base64_encode(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = Vec::with_capacity(bytes.len().div_ceil(3) * 4);
    let mut groups = bytes.chunks_exact(3);
    for group in &mut groups {
        let a = group[0] as usize;
        let b = group[1] as usize;
        let c = group[2] as usize;
        out.extend_from_slice(&[
            ALPHABET[a >> 2],
            ALPHABET[((a & 3) << 4) | (b >> 4)],
            ALPHABET[((b & 15) << 2) | (c >> 6)],
            ALPHABET[c & 63],
        ]);
    }
    match groups.remainder() {
        [a] => out.extend_from_slice(&[
            ALPHABET[(a >> 2) as usize],
            ALPHABET[((a & 3) << 4) as usize],
            b'=',
            b'=',
        ]),
        [a, b] => out.extend_from_slice(&[
            ALPHABET[(a >> 2) as usize],
            ALPHABET[(((a & 3) << 4) | (b >> 4)) as usize],
            ALPHABET[((b & 15) << 2) as usize],
            b'=',
        ]),
        _ => {}
    }
    String::from_utf8(out).expect("base64 alphabet is ASCII")
}

pub fn base64_decode(text: &str) -> Result<Vec<u8>, String> {
    fn digit(c: u8) -> Option<u8> {
        Some(match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return None,
        })
    }
    let clean = if text.bytes().any(|b| b.is_ascii_whitespace()) {
        Cow::Owned(text.bytes().filter(|b| !b.is_ascii_whitespace()).collect::<Vec<_>>())
    } else {
        Cow::Borrowed(text.as_bytes())
    };
    if !clean.len().is_multiple_of(4) {
        return Err("invalid base64 length".into());
    }
    let groups = clean.len() / 4;
    let mut out = Vec::with_capacity(groups * 3);
    for (index, chunk) in clean.chunks(4).enumerate() {
        let padding = chunk.iter().rev().take_while(|&&c| c == b'=').count();
        if padding > 2 {
            return Err("invalid base64 padding".into());
        }
        if padding > 0 && index + 1 != groups {
            return Err("base64 padding may only appear at the end".into());
        }
        let digits_len = 4 - padding;
        let mut digits = [0u8; 4];
        for (i, &c) in chunk[..digits_len].iter().enumerate() {
            digits[i] = digit(c).ok_or_else(|| "invalid base64 character".to_string())?;
        }
        if digits_len == 2 && digits[1] & 0x0f != 0 {
            return Err("invalid base64 trailing bits".into());
        }
        if digits_len == 3 && digits[2] & 0x03 != 0 {
            return Err("invalid base64 trailing bits".into());
        }
        let n = ((digits[0] as u32) << 18)
            | ((digits[1] as u32) << 12)
            | ((digits[2] as u32) << 6)
            | (digits[3] as u32);
        out.push((n >> 16) as u8);
        if digits_len > 2 {
            out.push((n >> 8) as u8);
        }
        if digits_len > 3 {
            out.push(n as u8);
        }
    }
    Ok(out)
}

fn wat_error(source: &str, err: &wast::Error) -> Diagnostic {
    let span = err.span();
    let start = span.offset();
    let (line, col) = span.linecol_in(source);
    let mut d = Diagnostic::error(err.message());
    d.line = Some(line as u32 + 1);
    d.column = Some(col as u32 + 1);
    d.offset = Some(start);
    let tail = source.get(start..).unwrap_or_default();
    let token_len = tail
        .chars()
        .take_while(|c| !c.is_whitespace() && !matches!(c, '(' | ')' | '"'))
        .count()
        .max(1);
    d.length = Some(token_len);
    d
}

fn assemble(source: &str) -> Result<Vec<u8>, Diagnostic> {
    let buffer = wast::parser::ParseBuffer::new(source).map_err(|e| wat_error(source, &e))?;
    let mut wat: wast::Wat<'_> = wast::parser::parse(&buffer).map_err(|e| wat_error(source, &e))?;
    wat.encode().map_err(|e| wat_error(source, &e))
}

fn browser_features() -> wasmparser::WasmFeatures {
    use wasmparser::WasmFeatures as F;
    F::MUTABLE_GLOBAL
        | F::SATURATING_FLOAT_TO_INT
        | F::SIGN_EXTENSION
        | F::REFERENCE_TYPES
        | F::MULTI_VALUE
        | F::BULK_MEMORY
        | F::FLOATS
}

fn signature(ft: &wasmparser::FuncType) -> String {
    let params: Vec<String> = ft.params().iter().map(|v| v.to_string()).collect();
    let results: Vec<String> = ft.results().iter().map(|v| v.to_string()).collect();
    format!("(func ({})) -> ({})", params.join(", "), results.join(", "))
}

fn kind_name(kind: ExternalKind) -> &'static str {
    match kind {
        ExternalKind::Func => "function",
        ExternalKind::Table => "table",
        ExternalKind::Memory => "memory",
        ExternalKind::Global => "global",
        ExternalKind::Tag => "tag",
        ExternalKind::FuncExact => "function",
    }
}

fn note_type(ty: ValType, used: &mut BTreeSet<&'static str>) {
    if matches!(ty, ValType::V128) {
        used.insert("simd");
    }
    if matches!(
        ty,
        ValType::Ref(_)
    ) {
        used.insert("reference-types");
    }
}

fn scan(bytes: &[u8]) -> Result<ModuleInfo, Vec<Diagnostic>> {
    let mut info = ModuleInfo {
        digest: sha256_hex(bytes),
        byte_len: bytes.len(),
        ..Default::default()
    };
    let mut types: Vec<wasmparser::FuncType> = Vec::new();
    let mut import_func_types: Vec<u32> = Vec::new();
    let mut defined_func_types: Vec<u32> = Vec::new();
    let mut memories: Vec<MemoryInfo> = Vec::new();
    let mut global_values: Vec<Option<i64>> = Vec::new();
    let mut exports_raw: Vec<(String, ExternalKind, u32)> = Vec::new();
    let mut used: BTreeSet<&'static str> = BTreeSet::new();
    let mut diags = Vec::new();

    for payload in wasmparser::Parser::new(0).parse_all(bytes) {
        let payload = match payload {
            Ok(p) => p,
            Err(e) => {
                diags.push(Diagnostic::error(e.to_string()));
                return Err(diags);
            }
        };
        match payload {
            Payload::TypeSection(reader) => {
                for group in reader {
                    let group = group.map_err(|e| vec![Diagnostic::error(e.to_string())])?;
                    for sub in group.types() {
                        if let wasmparser::CompositeInnerType::Func(ft) = &sub.composite_type.inner {
                            for v in ft.params().iter().chain(ft.results()) {
                                note_type(*v, &mut used);
                            }
                            if ft.results().len() > 1 {
                                used.insert("multi-value");
                            }
                            types.push(ft.clone());
                        } else {
                            used.insert("gc");
                        }
                    }
                }
            }
            Payload::ImportSection(reader) => {
                let mut push = |module: String, name: String, ty: TypeRef| {
                    let sig = match ty {
                        TypeRef::Func(index) => {
                            import_func_types.push(index);
                            types.get(index as usize).map(signature)
                        }
                        TypeRef::Memory(m) => {
                            memories.push(MemoryInfo {
                                initial: m.initial,
                                maximum: m.maximum,
                                shared: m.shared,
                                memory64: m.memory64,
                            });
                            if m.shared {
                                used.insert("threads");
                            }
                            if m.memory64 {
                                used.insert("memory64");
                            }
                            None
                        }
                        TypeRef::Global(_) => {
                            global_values.push(None);
                            None
                        }
                        _ => None,
                    };
                    info.imports.push(ImportInfo {
                        module,
                        name,
                        kind: match ty {
                            TypeRef::Func(_) | TypeRef::FuncExact(_) => "function",
                            TypeRef::Table(_) => "table",
                            TypeRef::Memory(_) => "memory",
                            TypeRef::Global(_) => "global",
                            TypeRef::Tag(_) => "tag",
                        }
                        .into(),
                        signature: sig,
                    });
                };
                for group in reader {
                    let group = group.map_err(|e| vec![Diagnostic::error(e.to_string())])?;
                    match group {
                        Imports::Single(_, imp) => push(
                            imp.module.to_string(),
                            imp.name.to_string(),
                            imp.ty,
                        ),
                        Imports::Compact1 { module, items } => {
                            for item in items {
                                let item = item.map_err(|e| vec![Diagnostic::error(e.to_string())])?;
                                push(module.to_string(), item.name.to_string(), item.ty);
                            }
                        }
                        Imports::Compact2 { module, ty, names } => {
                            for name in names {
                                let name = name.map_err(|e| vec![Diagnostic::error(e.to_string())])?;
                                push(module.to_string(), name.to_string(), ty);
                            }
                        }
                    }
                }
            }
            Payload::FunctionSection(reader) => {
                for ty in reader {
                    defined_func_types.push(ty.map_err(|e| vec![Diagnostic::error(e.to_string())])?);
                }
            }
            Payload::MemorySection(reader) => {
                for m in reader {
                    let m = m.map_err(|e| vec![Diagnostic::error(e.to_string())])?;
                    memories.push(MemoryInfo {
                        initial: m.initial,
                        maximum: m.maximum,
                        shared: m.shared,
                        memory64: m.memory64,
                    });
                    if m.shared {
                        used.insert("threads");
                    }
                    if m.memory64 {
                        used.insert("memory64");
                    }
                }
            }
            Payload::GlobalSection(reader) => {
                for g in reader {
                    let g = g.map_err(|e| vec![Diagnostic::error(e.to_string())])?;
                    let mut ops = g.init_expr.get_operators_reader();
                    let value = match ops.read() {
                        Ok(wasmparser::Operator::I32Const { value }) => Some(value as i64),
                        _ => None,
                    };
                    global_values.push(value);
                }
            }
            Payload::ExportSection(reader) => {
                for e in reader {
                    let e = e.map_err(|e| vec![Diagnostic::error(e.to_string())])?;
                    exports_raw.push((e.name.to_string(), e.kind, e.index));
                }
            }
            Payload::StartSection { .. } => info.has_start = true,
            Payload::DataSection(reader) => {
                for d in reader {
                    info.data_bytes += d.map_err(|e| vec![Diagnostic::error(e.to_string())])?.data.len();
                }
            }
            _ => {}
        }
    }

    info.functions = import_func_types.len() + defined_func_types.len();
    info.globals = global_values.len();
    let mut func_types = import_func_types;
    func_types.extend(defined_func_types);
    for (name, kind, index) in exports_raw {
        let sig = if kind == ExternalKind::Func {
            func_types
                .get(index as usize)
                .and_then(|t| types.get(*t as usize))
                .map(signature)
        } else {
            None
        };
        let value = if kind == ExternalKind::Global {
            global_values.get(index as usize).copied().flatten()
        } else {
            None
        };
        info.exports.push(ExportInfo {
            name,
            kind: kind_name(kind).into(),
            signature: sig,
            value,
        });
    }
    info.memories = memories;
    info.features = used.iter().map(|s| s.to_string()).collect();
    Ok(info)
}

fn import_signature(name: &str) -> Option<&'static str> {
    Some(match name {
        "render_submit" => "(func (i32, i32)) -> (i32)",
        "state_size" => "(func (i32, i32)) -> (i32)",
        "state_read" => "(func (i32, i32, i32, i32)) -> (i32)",
        "state_write" => "(func (i32, i32, i32, i32)) -> (i32)",
        "state_delete" => "(func (i32, i32)) -> (i32)",
        "request_submit" => "(func (i32, i32)) -> (i32)",
        "buffer_size" => "(func (i32)) -> (i32)",
        "buffer_read" => "(func (i32, i32, i32, i32)) -> (i32)",
        "buffer_retain" => "(func (i32)) -> (i32)",
        "buffer_release" => "(func (i32)) -> (i32)",
        "log" => "(func (i32, i32, i32)) -> (i32)",
        "clock_now" => "(func ()) -> (f64)",
        "random_fill" => "(func (i32, i32)) -> (i32)",
        _ => return None,
    })
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum BuildProfile {
    Application,
    LinkedApplication,
    Library,
}

fn workspace_import(module: &str, kind: &str) -> bool {
    kind == "function" && module.strip_prefix("workspace:").is_some_and(|name| {
        !name.is_empty() && name.len() <= 64 && name.bytes().all(|b| b.is_ascii_alphanumeric() || b"_-.".contains(&b))
    })
}

fn abi_diagnostics(info: &ModuleInfo, profile: BuildProfile) -> Vec<Diagnostic> {
    let mut d = Vec::new();
    if info.has_start {
        d.push(Diagnostic::error(
            "ABI: start sections are rejected; initialization must be an explicit BOOT event",
        ));
    }
    let memory = info
        .exports
        .iter()
        .find(|e| e.name == "memory" && e.kind == "memory");
    // Export index is not retained in ExportInfo; the shell profile permits one
    // non-shared memory, and any memory must satisfy the same bounds.
    if profile != BuildProfile::Library && memory.is_none() {
        d.push(Diagnostic::error("ABI: export the application memory as `memory`"));
    }

    if profile == BuildProfile::Library {
        for imp in &info.imports {
            if !workspace_import(&imp.module, &imp.kind) {
                d.push(Diagnostic::error(format!(
                    "ABI: library imports must be workspace functions: `{}::{}`", imp.module, imp.name
                )));
            }
        }
        return d;
    }
    for m in &info.memories {
        if m.memory64 {
            d.push(Diagnostic::error("ABI: the shell profile requires wasm32 memory"));
        }
        if m.shared {
            d.push(Diagnostic::error("ABI: the shell profile requires non-shared memory"));
        }
        match m.maximum {
            Some(max) if max <= MAX_MEMORY_PAGES => {}
            Some(max) => d.push(Diagnostic::error(format!(
                "ABI: declared memory maximum {max} pages exceeds {MAX_MEMORY_PAGES}"
            ))),
            None => d.push(Diagnostic::error(
                "ABI: memory must declare a maximum (for example (memory (export \"memory\") 8 1024))",
            )),
        }
    }

    let required = [
        ("app_alloc", "(func (i32)) -> (i32)"),
        ("app_free", "(func (i32, i32)) -> ()"),
        ("app_event", "(func (i32, i32, i32)) -> (i32)"),
    ];
    for (name, sig) in required {
        match info.exports.iter().find(|e| e.name == name && e.kind == "function") {
            Some(e) if e.signature.as_deref() == Some(sig) => {}
            Some(e) => d.push(Diagnostic::error(format!(
                "ABI: `{name}` must be {sig} (found {})",
                e.signature.as_deref().unwrap_or("non-function")
            ))),
            None => d.push(Diagnostic::error(format!("ABI: export `{name}` as {sig}"))),
        }
    }

    let allowed_exports = ["memory", "app_alloc", "app_free", "app_event", "app_source_event_metadata_only"];
    for e in &info.exports {
        if e.name == "app_source_event_metadata_only"
            && (e.kind != "global" || !matches!(e.value, Some(0 | 1)))
        {
            d.push(Diagnostic::error(
                "ABI: app_source_event_metadata_only must be an i32 global initialized to 0 or 1",
            ));
        }
        if !allowed_exports.contains(&e.name.as_str()) && !e.name.starts_with("debug_") {
            d.push(Diagnostic::error(format!(
                "ABI: export `{}` is not part of the application profile",
                e.name
            )));
        }
    }

    for imp in &info.imports {
        if profile == BuildProfile::LinkedApplication && workspace_import(&imp.module, &imp.kind) {
            continue;
        }
        if imp.module != HOST_MODULE {
            d.push(Diagnostic::error(format!(
                "ABI: unsupported import `{}::{}`; only `{HOST_MODULE}` is available",
                imp.module, imp.name
            )));
            continue;
        }
        if imp.kind != "function" {
            d.push(Diagnostic::error(format!(
                "ABI: `{HOST_MODULE}` may only provide functions; `{}` is a {}",
                imp.name, imp.kind
            )));
            continue;
        }
        match import_signature(&imp.name) {
            Some(expected) if imp.signature.as_deref() == Some(expected) => {}
            Some(expected) => d.push(Diagnostic::error(format!(
                "ABI: import `{HOST_MODULE}.{}` must be {expected} (found {})",
                imp.name,
                imp.signature.as_deref().unwrap_or("non-function")
            ))),
            None => d.push(Diagnostic::error(format!(
                "ABI: unknown host import `{HOST_MODULE}.{}`",
                imp.name
            ))),
        }
    }
    d
}

pub fn build(source: &str) -> BuildOutput {
    let (mut output, bytes) = build_bytes(source);
    if output.ok {
        output.artifact_base64 = Some(base64_encode(&bytes));
    }
    output
}

pub fn build_bytes(source: &str) -> (BuildOutput, Vec<u8>) {
    build_bytes_with_digest(source, sha256_hex(source.as_bytes()))
}

/// The browser host can supply a digest that it already computed over the
/// exact source bytes that it passes to the compiler.
pub fn build_bytes_with_digest(source: &str, source_digest: String) -> (BuildOutput, Vec<u8>) {
    build_profile_bytes(source, source_digest, BuildProfile::Application)
}

pub fn build_profile_bytes(source: &str, source_digest: String, profile: BuildProfile) -> (BuildOutput, Vec<u8>) {
    let base = |stage: &str, diagnostics: Vec<Diagnostic>| (BuildOutput {
        ok: false,
        stage: stage.into(),
        diagnostics,
        artifact_base64: None,
        source_digest: source_digest.clone(),
        wasm_digest: None,
        module: None,
        toolchain: TOOLCHAIN_IDENTITY.into(),
    }, Vec::new());
    if source.len() > MAX_SOURCE_BYTES {
        return base(
            "source-limit",
            vec![Diagnostic::error(format!(
                "source is {} bytes; the limit is {MAX_SOURCE_BYTES}",
                source.len()
            ))],
        );
    }
    let bytes = match assemble(source) {
        Ok(bytes) => bytes,
        Err(d) => return base("assemble", vec![d]),
    };
    if bytes.len() > MAX_BINARY_BYTES {
        return base(
            "binary-limit",
            vec![Diagnostic::error(format!(
                "binary is {} bytes; the limit is {MAX_BINARY_BYTES}",
                bytes.len()
            ))],
        );
    }
    let mut validator = wasmparser::Validator::new_with_features(browser_features());
    if let Err(e) = validator.validate_all(&bytes) {
        return base(
            "validate",
            vec![Diagnostic {
                offset: Some(e.offset() as usize),
                ..Diagnostic::error(e.message())
            }],
        );
    }
    let info = match scan(&bytes) {
        Ok(info) => info,
        Err(d) => return base("inspect", d),
    };
    let abi = abi_diagnostics(&info, profile);
    if abi.iter().any(|d| d.severity == "error") {
        return (BuildOutput {
            ok: false,
            stage: "abi".into(),
            diagnostics: abi,
            artifact_base64: None,
            source_digest,
            wasm_digest: Some(info.digest.clone()),
            module: Some(info),
            toolchain: TOOLCHAIN_IDENTITY.into(),
        }, Vec::new());
    }
    (BuildOutput {
        ok: true,
        stage: "complete".into(),
        diagnostics: abi,
        artifact_base64: None,
        source_digest,
        wasm_digest: Some(info.digest.clone()),
        module: Some(info),
        toolchain: TOOLCHAIN_IDENTITY.into(),
    }, bytes)
}

pub fn inspect(artifact_base64: &str) -> Result<ModuleInfo, Vec<Diagnostic>> {
    let bytes = base64_decode(artifact_base64)
        .map_err(|e| vec![Diagnostic::error(format!("invalid artifact base64: {e}"))])?;
    inspect_bytes(&bytes)
}

pub fn inspect_bytes(bytes: &[u8]) -> Result<ModuleInfo, Vec<Diagnostic>> {
    if bytes.len() > MAX_BINARY_BYTES {
        return Err(vec![Diagnostic::error("artifact exceeds the binary size limit")]);
    }
    let mut validator = wasmparser::Validator::new_with_features(browser_features());
    validator
        .validate_all(bytes)
        .map_err(|e| vec![Diagnostic { offset: Some(e.offset() as usize), ..Diagnostic::error(e.message()) }])?;
    scan(bytes)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    LParen,
    RParen,
    Atom,
    String,
}

#[derive(Debug, Clone, Copy)]
struct Token {
    kind: Kind,
    start: usize,
    end: usize,
}

fn lex(source: &str) -> Vec<Token> {
    let bytes = source.as_bytes();
    let mut tokens = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b' ' | b'\t' | b'\r' | b'\n' => i += 1,
            b'(' if i + 1 < bytes.len() && bytes[i + 1] == b';' => {
                let mut depth = 1;
                i += 2;
                while i < bytes.len() && depth > 0 {
                    if i + 1 < bytes.len() && bytes[i] == b'(' && bytes[i + 1] == b';' {
                        depth += 1;
                        i += 2;
                    } else if i + 1 < bytes.len() && bytes[i] == b';' && bytes[i + 1] == b')' {
                        depth -= 1;
                        i += 2;
                    } else {
                        i += 1;
                    }
                }
            }
            b';' if i + 1 < bytes.len() && bytes[i + 1] == b';' => {
                while i < bytes.len() && bytes[i] != b'\n' {
                    i += 1;
                }
            }
            b'(' => {
                tokens.push(Token { kind: Kind::LParen, start: i, end: i + 1 });
                i += 1;
            }
            b')' => {
                tokens.push(Token { kind: Kind::RParen, start: i, end: i + 1 });
                i += 1;
            }
            b'"' => {
                let start = i;
                i += 1;
                while i < bytes.len() {
                    match bytes[i] {
                        b'\\' => i = (i + 2).min(bytes.len()),
                        b'"' => {
                            i += 1;
                            break;
                        }
                        _ => i += 1,
                    }
                }
                tokens.push(Token { kind: Kind::String, start, end: i });
            }
            _ => {
                let start = i;
                while i < bytes.len()
                    && !bytes[i].is_ascii_whitespace()
                    && !matches!(bytes[i], b'(' | b')' | b'"')
                {
                    i += 1;
                }
                tokens.push(Token { kind: Kind::Atom, start, end: i });
            }
        }
    }
    tokens
}

fn line_starts(source: &str) -> Vec<usize> {
    let mut starts = vec![0];
    starts.extend(memchr::memchr_iter(b'\n', source.as_bytes()).map(|index| index + 1));
    starts
}

fn matching_close(tokens: &[Token], open: usize) -> Option<usize> {
    let mut depth = 0usize;
    for (i, token) in tokens.iter().enumerate().skip(open) {
        match token.kind {
            Kind::LParen => depth += 1,
            Kind::RParen => {
                depth -= 1;
                if depth == 0 {
                    return Some(i);
                }
            }
            _ => {}
        }
    }
    None
}

pub fn outline(source: &str) -> Vec<OutlineEntry> {
    let tokens = lex(source);
    let starts = line_starts(source);
    let mut depth = 0usize;
    let mut out = Vec::new();
    for (i, token) in tokens.iter().enumerate() {
        match token.kind {
            Kind::LParen => depth += 1,
            Kind::RParen => depth = depth.saturating_sub(1),
            Kind::Atom if depth == 2 => {
                let kw = &source[token.start..token.end];
                if !matches!(kw, "func" | "global" | "data" | "memory" | "table" | "type" | "elem") {
                    continue;
                }
                let open = if i > 0 && tokens[i - 1].kind == Kind::LParen {
                    Some(i - 1)
                } else {
                    None
                };
                let Some(open) = open else { continue };
                let Some(close) = matching_close(&tokens, open) else { continue };
                let name = tokens
                    .get(i + 1)
                    .filter(|t| t.kind == Kind::Atom)
                    .map(|t| &source[t.start..t.end])
                    .and_then(|text| text.strip_prefix('$'))
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .or_else(|| {
                        tokens[i + 1..=close].iter().find_map(|t| {
                            if t.kind != Kind::String {
                                return None;
                            }
                            let inner = source[t.start..t.end].trim_matches('"');
                            inner
                                .chars()
                                .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.' || c == '-')
                                .then(|| inner.to_string())
                        })
                    })
                    .unwrap_or_else(|| format!("{kw}#{i}"));
                let mut preview = String::new();
                for word in source[token.start..tokens[close].end].split_whitespace() {
                    if !preview.is_empty() {
                        preview.push(' ');
                    }
                    preview.push_str(word);
                }
                out.push(OutlineEntry {
                    kind: kw.to_string(),
                    name,
                    start_byte: tokens[open].start,
                    end_byte: tokens[close].end,
                    line: starts.partition_point(|&start| start <= tokens[open].start) as u32,
                    preview,
                });
            }
            _ => {}
        }
    }
    out
}

fn decode_wat_string(literal: &str) -> Result<Vec<u8>, String> {
    let inner = literal
        .strip_prefix('"')
        .and_then(|s| s.strip_suffix('"'))
        .ok_or_else(|| "not a WAT string".to_string())?;
    let bytes = inner.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] != b'\\' {
            out.push(bytes[i]);
            i += 1;
            continue;
        }
        i += 1;
        if i >= bytes.len() {
            return Err("trailing escape in WAT string".into());
        }
        match bytes[i] {
            b'n' => { out.push(b'\n'); i += 1; }
            b'r' => { out.push(b'\r'); i += 1; }
            b't' => { out.push(b'\t'); i += 1; }
            b'\\' => { out.push(b'\\'); i += 1; }
            b'"' => { out.push(b'"'); i += 1; }
            b'\'' => { out.push(b'\''); i += 1; }
            b'u' if i + 1 < bytes.len() && bytes[i + 1] == b'{' => {
                let close = inner[i + 2..].find('}').ok_or("unterminated unicode escape")? + i + 2;
                let hex = &inner[i + 2..close];
                let ch = u32::from_str_radix(hex, 16).map_err(|_| "invalid unicode escape")?;
                let c = char::from_u32(ch).ok_or("invalid unicode scalar")?;
                let mut buf = [0u8; 4];
                out.extend_from_slice(c.encode_utf8(&mut buf).as_bytes());
                i = close + 1;
            }
            hi if (hi as char).is_ascii_hexdigit() => {
                let lo = *bytes.get(i + 1).ok_or("short hex escape")?;
                if !(lo as char).is_ascii_hexdigit() {
                    return Err("invalid hex escape".into());
                }
                let value = u8::from_str_radix(&inner[i..i + 2], 16).map_err(|_| "invalid hex escape")?;
                out.push(value);
                i += 2;
            }
            other => return Err(format!("unsupported WAT escape \\{}", other as char)),
        }
    }
    Ok(out)
}

fn encode_wat_string(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::from("\"");
    for &b in bytes {
        match b {
            b'"' => out.push_str("\\\""),
            b'\\' => out.push_str("\\\\"),
            b'\n' => out.push_str("\\n"),
            b'\r' => out.push_str("\\r"),
            b'\t' => out.push_str("\\t"),
            0x20..=0x7e => out.push(b as char),
            _ => {
                out.push('\\');
                out.push(HEX[(b >> 4) as usize] as char);
                out.push(HEX[(b & 0x0f) as usize] as char);
            }
        }
    }
    out.push('"');
    out
}

fn form_named(
    tokens: &[Token],
    source: &str,
    depth1_keyword: &str,
    name: &str,
) -> Result<(usize, usize), String> {
    let mut depth = 0usize;
    for (i, token) in tokens.iter().enumerate() {
        match token.kind {
            Kind::LParen => depth += 1,
            Kind::RParen => depth = depth.saturating_sub(1),
            Kind::Atom if depth == 2 => {
                if &source[token.start..token.end] != depth1_keyword {
                    continue;
                }
                if i == 0 || tokens[i - 1].kind != Kind::LParen {
                    continue;
                }
                let open = i - 1;
                let close = matching_close(tokens, open).ok_or("unbalanced WAT form")?;
                let found = tokens[i + 1..=close].iter().any(|t| {
                    t.kind == Kind::Atom && &source[t.start..t.end] == name
                });
                if found {
                    return Ok((open, close));
                }
            }
            _ => {}
        }
    }
    Err(format!("no `{depth1_keyword} {name}` form found"))
}

pub fn set_string(source: &str, segment: &str, text: &str) -> Result<String, Vec<Diagnostic>> {
    if !segment
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-' || c == '.')
    {
        return Err(vec![Diagnostic::error("segment name contains unsupported characters")]);
    }
    let bytes = text.as_bytes();
    let tokens = lex(source);
    let data_name = format!("$s_{segment}");
    let len_name = format!("$len_{segment}");
    let (data_open, data_close) = form_named(&tokens, source, "data", &data_name)
        .map_err(|e| vec![Diagnostic::error(e)])?;
    let (len_open, len_close) = form_named(&tokens, source, "global", &len_name)
        .map_err(|e| vec![Diagnostic::error(e)])?;
    let string_token = tokens[data_open..=data_close]
        .iter()
        .find(|t| t.kind == Kind::String)
        .copied()
        .ok_or_else(|| vec![Diagnostic::error("named data segment has no string literal")])?;
    let mut old_bytes = decode_wat_string(&source[string_token.start..string_token.end])
        .map_err(|e| vec![Diagnostic::error(format!("data segment literal: {e}"))])?;
    if old_bytes.last() == Some(&0) && bytes.last() != Some(&0) {
        old_bytes = bytes.to_vec();
        old_bytes.push(0);
    } else {
        old_bytes = bytes.to_vec();
    }

    let num_token = tokens[len_open..=len_close]
        .iter()
        .rev()
        .find(|t| {
            t.kind == Kind::Atom
                && source[t.start..t.end].parse::<u32>().is_ok()
        })
        .copied()
        .ok_or_else(|| vec![Diagnostic::error("paired length global has no integer constant")])?;

    let mut replacements = vec![
        (string_token.start, string_token.end, encode_wat_string(&old_bytes)),
        (num_token.start, num_token.end, bytes.len().to_string()),
    ];
    replacements.sort_by_key(|r| std::cmp::Reverse(r.0));
    let mut out = source.to_string();
    for (start, end, replacement) in replacements {
        out.replace_range(start..end, &replacement);
    }
    Ok(out)
}

pub fn run_command(command: Command) -> CommandOutput {
    match command {
        Command::Build { source } => {
            let build = self::build(&source);
            CommandOutput {
                ok: build.ok,
                diagnostics: build.diagnostics.clone(),
                build: Some(build),
                ..Default::default()
            }
        }
        Command::Outline { source } => {
            let entries = outline(&source);
            let syntax = assemble(&source);
            let diagnostics = match syntax {
                Ok(_) => Vec::new(),
                Err(d) => vec![d],
            };
            CommandOutput {
                ok: true,
                diagnostics,
                outline: Some(entries),
                ..Default::default()
            }
        }
        Command::SetString { source, segment, text } => match set_string(&source, &segment, &text) {
            Ok(source) => CommandOutput {
                ok: true,
                source: Some(source),
                diagnostics: Vec::new(),
                ..Default::default()
            },
            Err(diagnostics) => CommandOutput {
                ok: false,
                diagnostics,
                ..Default::default()
            },
        },
        Command::Inspect { artifact_base64 } => match inspect(&artifact_base64) {
            Ok(module) => CommandOutput {
                ok: true,
                module: Some(module),
                ..Default::default()
            },
            Err(diagnostics) => CommandOutput {
                ok: false,
                diagnostics,
                ..Default::default()
            },
        },
    }
}
