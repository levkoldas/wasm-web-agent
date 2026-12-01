use std::alloc::{alloc, dealloc, Layout};
use std::cell::RefCell;
use workbench_compiler_core::{build_bytes, build_bytes_with_digest, build_profile_bytes, inspect_bytes, run_command, sha256_hex, BuildProfile, Command, CommandOutput, Diagnostic};

thread_local! {
    static ARTIFACT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static RESULT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

#[no_mangle]
pub extern "C" fn compiler_alloc(len: usize) -> *mut u8 {
    if len == 0 {
        return std::ptr::null_mut();
    }
    let layout = Layout::from_size_align(len, 8).expect("valid allocation layout");
    unsafe { alloc(layout) }
}

/// # Safety
/// `ptr` must have been allocated by `compiler_alloc` with the same `len`.
#[no_mangle]
pub unsafe extern "C" fn compiler_dealloc(ptr: *mut u8, len: usize) {
    if ptr.is_null() || len == 0 {
        return;
    }
    let layout = Layout::from_size_align(len, 8).expect("valid allocation layout");
    unsafe { dealloc(ptr, layout) }
}

#[no_mangle]
pub extern "C" fn compiler_result_ptr() -> *const u8 {
    RESULT.with(|r| r.borrow().as_ptr())
}

#[no_mangle]
pub extern "C" fn compiler_result_len() -> usize {
    RESULT.with(|r| r.borrow().len())
}

#[no_mangle]
pub extern "C" fn compiler_result_clear() {
    RESULT.with(|r| r.borrow_mut().clear());
    ARTIFACT.with(|a| *a.borrow_mut() = Vec::new());
}

#[no_mangle]
pub extern "C" fn compiler_artifact_ptr() -> *const u8 {
    ARTIFACT.with(|a| a.borrow().as_ptr())
}

#[no_mangle]
pub extern "C" fn compiler_artifact_len() -> usize {
    ARTIFACT.with(|a| a.borrow().len())
}

/// # Safety
/// `ptr` must point to `len` readable bytes in compiler memory for the call.
#[no_mangle]
pub unsafe extern "C" fn compiler_build(ptr: *const u8, len: usize) {
    compiler_result_clear();
    let input = if len == 0 { &[] } else { unsafe { std::slice::from_raw_parts(ptr, len) } };
    build_result(input, None, BuildProfile::Application);
}

/// # Safety
/// `ptr` must point to `len` readable bytes in compiler memory for the call.
#[no_mangle]
pub unsafe extern "C" fn compiler_build_linked(ptr: *const u8, len: usize, library: u32) {
    compiler_result_clear();
    let input = if len == 0 { &[] } else { unsafe { std::slice::from_raw_parts(ptr, len) } };
    let profile = if library == 0 { BuildProfile::LinkedApplication } else { BuildProfile::Library };
    build_result(input, None, profile);
}

/// # Safety
/// `ptr` must point to `len + digest_len` readable bytes. The host has already
/// hashed the immutable source at `ptr[..len]` with SHA-256.
#[no_mangle]
pub unsafe extern "C" fn compiler_build_prehashed(ptr: *const u8, len: usize, digest_len: usize) {
    compiler_result_clear();
    if digest_len != 71 {
        invalid_digest();
        return;
    }
    let bytes = unsafe { std::slice::from_raw_parts(ptr, len + digest_len) };
    let (input, digest) = bytes.split_at(len);
    let Ok(digest) = std::str::from_utf8(digest) else {
        invalid_digest();
        return;
    };
    if !digest.starts_with("sha256:") || !digest.as_bytes()[7..].iter().all(u8::is_ascii_hexdigit) {
        invalid_digest();
        return;
    }
    build_result(input, Some(digest), BuildProfile::Application);
}

fn invalid_digest() {
    set_result(&CommandOutput {
        diagnostics: vec![Diagnostic::error("invalid precomputed source digest")],
        ..Default::default()
    });
}

fn build_result(input: &[u8], source_digest: Option<&str>, profile: BuildProfile) {
    match std::str::from_utf8(input) {
        Ok(source) => {
            let (build, bytes) = match (source_digest, profile) {
                (Some(digest), BuildProfile::Application) => build_bytes_with_digest(source, digest.to_owned()),
                (None, BuildProfile::Application) => build_bytes(source),
                (digest, profile) => build_profile_bytes(source, digest.map(str::to_owned).unwrap_or_else(|| sha256_hex(input)), profile),
            };
            let output = CommandOutput {
                ok: build.ok,
                diagnostics: build.diagnostics.clone(),
                build: Some(build),
                ..Default::default()
            };
            set_result(&output);
            ARTIFACT.with(|a| *a.borrow_mut() = bytes);
        }
        Err(_) => set_result(&CommandOutput {
            diagnostics: vec![Diagnostic::error("source is not valid UTF-8")],
            ..Default::default()
        }),
    }
}

/// # Safety
/// `ptr` must point to `len` readable bytes in compiler memory for the call.
#[no_mangle]
pub unsafe extern "C" fn compiler_inspect(ptr: *const u8, len: usize) {
    compiler_result_clear();
    let bytes = if len == 0 { &[] } else { unsafe { std::slice::from_raw_parts(ptr, len) } };
    let output = match inspect_bytes(bytes) {
        Ok(module) => CommandOutput { ok: true, module: Some(module), ..Default::default() },
        Err(diagnostics) => CommandOutput { diagnostics, ..Default::default() },
    };
    set_result(&output);
}

fn set_result(value: &CommandOutput) {
    RESULT.with(|result| {
        let mut result = result.borrow_mut();
        result.clear();
        if serde_json::to_writer(&mut *result, value).is_err() {
            result.clear();
            result.extend_from_slice(br#"{"ok":false,"diagnostics":[{"severity":"error","message":"compiler result serialization failed"}]}"#);
        }
    });
}

/// # Safety
/// `ptr` must point to at least `len` readable bytes for the duration of the call.
#[no_mangle]
pub unsafe extern "C" fn compiler_run(ptr: *const u8, len: usize) -> u32 {
    compiler_result_clear();
    if ptr.is_null() || len == 0 {
        set_result(&CommandOutput {
            ok: false,
            diagnostics: vec![workbench_compiler_core::Diagnostic::error("empty compiler command")],
            ..Default::default()
        });
        return 1;
    }
    let input = unsafe { std::slice::from_raw_parts(ptr, len) };
    let command = serde_json::from_slice::<Command>(input);
    match command {
        Ok(command) => {
            let output = run_command(command);
            let ok = output.ok;
            set_result(&output);
            if ok { 0 } else { 1 }
        }
        Err(error) => {
            set_result(&CommandOutput {
                ok: false,
                diagnostics: vec![workbench_compiler_core::Diagnostic::error(format!(
                    "invalid command JSON: {error}"
                ))],
                ..Default::default()
            });
            1
        }
    }
}
