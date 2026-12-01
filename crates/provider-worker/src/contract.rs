// Generate the same numeric interface for the Wasm policy and its HTTP host.
// Rejections follow the three action codes so the host can return them directly.
macro_rules! constants {
    ($emit:ident) => {
        $emit! {
            ALLOW = 0, PREFLIGHT = 1, HEALTH = 2,
            GET = 0, POST = 1, OPTIONS = 2, OTHER = 3,
            UNKNOWN_ROUTE = 0, HEALTH_ROUTE = 1, MODELS = 2, CHAT = 3,
            OPTIONAL_SESSION = 4, REQUIRED_SESSION = 5,
            ORIGIN_ALLOWED = 0, ORIGIN_MISSING = 1, ORIGIN_INVALID = 2, ORIGIN_DENIED = 3,
            AUTHORIZED = 1, JSON_BODY = 2, SESSION_PRESENT = 4, SESSION_VALID = 8, BODY_PRESENT = 16,
            MAX_BODY_BYTES = 8_388_608,
        }
    };
}

macro_rules! rejections {
    ($emit:ident) => {
        $emit! {
            NO_ORIGIN = 3 => 503, "Proxy origin is not configured";
            INVALID_ORIGIN = 4 => 503, "Proxy origin is invalid";
            DENIED_ORIGIN = 5 => 403, "Origin is not allowed";
            NO_ROUTE = 6 => 404, "Unknown proxy route";
            WRONG_METHOD = 7 => 405, "Method is not allowed";
            WRONG_HEADER = 8 => 400, "Request header is not allowed";
            NO_KEY = 9 => 401, "A provider bearer key is required";
            WRONG_MEDIA = 10 => 415, "Expected an uncompressed application/json body";
            NO_LENGTH = 11 => 411, "Content-Length is required";
            WRONG_LENGTH = 12 => 400, "Invalid request body length";
            TOO_LARGE = 13 => 413, "Request exceeds the 8 MiB limit";
            WRONG_SESSION = 14 => 400, "A valid OpenCode session ID is required";
            NO_BODY = 15 => 400, "Request body is required";
            UPSTREAM_FAILED = 16 => 502, "The provider could not be reached";
            UPSTREAM_REDIRECT = 17 => 502, "The provider returned a redirect";
        }
    };
}
