#![cfg(target_arch = "wasm32")]
#![no_std]

#[macro_use]
mod contract;

macro_rules! define_constants {
    ($($name:ident = $value:literal),* $(,)?) => {
        $(#[allow(dead_code)] const $name: u32 = $value;)*
    };
}

macro_rules! define_rejections {
    ($($name:ident = $value:literal => $status:literal, $message:literal;)*) => {
        define_constants! { $($name = $value,)* }
    };
}

constants!(define_constants);
rejections!(define_rejections);

#[panic_handler]
fn panic(_: &core::panic::PanicInfo<'_>) -> ! {
    core::arch::wasm32::unreachable()
}

#[no_mangle]
pub extern "C" fn select(rule: u32, method: u32, origin: u32) -> u32 {
    if rule == HEALTH_ROUTE && method == GET {
        return HEALTH;
    }
    match origin {
        ORIGIN_ALLOWED => {}
        ORIGIN_MISSING => return NO_ORIGIN,
        ORIGIN_INVALID => return INVALID_ORIGIN,
        ORIGIN_DENIED => return DENIED_ORIGIN,
        _ => return INVALID_ORIGIN,
    }
    if !(MODELS..=REQUIRED_SESSION).contains(&rule) {
        return NO_ROUTE;
    }
    if method == OPTIONS {
        return PREFLIGHT;
    }
    if matches_method(rule, method) {
        ALLOW
    } else {
        WRONG_METHOD
    }
}

fn matches_method(rule: u32, method: u32) -> bool {
    method == if rule == MODELS { GET } else { POST }
}

#[no_mangle]
pub extern "C" fn check_preflight(rule: u32, method: u32, headers_allowed: u32) -> u32 {
    if !matches_method(rule, method) {
        WRONG_METHOD
    } else if headers_allowed == 0 {
        WRONG_HEADER
    } else {
        ALLOW
    }
}

#[no_mangle]
pub extern "C" fn check_request(rule: u32, flags: u32, bytes: f64) -> u32 {
    if flags & AUTHORIZED == 0 {
        return NO_KEY;
    }
    if rule < CHAT {
        return ALLOW;
    }
    if flags & JSON_BODY == 0 {
        return WRONG_MEDIA;
    }
    // The host uses -1 for an absent header and NaN for malformed lengths.
    if bytes < 0.0 {
        return NO_LENGTH;
    }
    if bytes.is_nan() || bytes == 0.0 {
        return WRONG_LENGTH;
    }
    if bytes > f64::from(MAX_BODY_BYTES) {
        return TOO_LARGE;
    }
    if (rule == REQUIRED_SESSION || (rule == OPTIONAL_SESSION && flags & SESSION_PRESENT != 0))
        && flags & SESSION_VALID == 0
    {
        return WRONG_SESSION;
    }
    if flags & BODY_PRESENT == 0 {
        return NO_BODY;
    }
    ALLOW
}

#[no_mangle]
pub extern "C" fn check_response(status: u32) -> u32 {
    match status {
        0 => UPSTREAM_FAILED,
        300..=399 => UPSTREAM_REDIRECT,
        _ => ALLOW,
    }
}
