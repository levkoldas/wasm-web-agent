import module from "./index_bg.wasm";
import {
  ALLOW, PREFLIGHT, HEALTH, GET, POST, OPTIONS, OTHER, UNKNOWN_ROUTE, HEALTH_ROUTE, HEALTH_PATH,
  MODELS, CHAT,
  OPTIONAL_SESSION, ORIGIN_ALLOWED, ORIGIN_MISSING, ORIGIN_INVALID, ORIGIN_DENIED,
  AUTHORIZED, JSON_BODY, SESSION_PRESENT, SESSION_VALID, BODY_PRESENT, MAX_BODY_BYTES,
  DENIED_ORIGIN, ROUTES,
} from "./manifest.mjs";
import {
  policyFor, preflightAllows, preflightResponse, errorResponse, forwardResponse,
} from "./transport.mjs";

const {select, check_preflight, check_request, check_response} =
  new WebAssembly.Instance(module).exports;

const originPattern = /^(?:https:\/\/|http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::|$))/;
const bearer = /^bearer [\x21-\x2b\x2d-\x7e]{1,2048}$/i;
const sessionPattern = /^ses_[A-Za-z0-9_-]{1,124}$/;
const json = /^\s*application\/json\s*(?:;|$)/i;
const decimal = /^\+?[0-9]+$/;
const sessionName = "x-opencode-session";
// A maximum-length DNS authority, a port, and the longest fixed route fit.
const maxRouteUrl = 320;
// The first slash after the authority starts at offset 8 for http://a/.
const authorityEnd = 8;

let cachedOrigin;
let health;

function classifyOrigin(origin, header) {
  if (origin == null) return ORIGIN_MISSING;
  if (origin !== cachedOrigin) {
    if (typeof origin !== "string" || !originPattern.test(origin)) return ORIGIN_INVALID;
    cachedOrigin ??= origin;
  }
  return header === origin ? ORIGIN_ALLOWED : ORIGIN_DENIED;
}

function methodId(method) {
  switch (method) {
    case "GET": return GET;
    case "POST": return POST;
    case "OPTIONS": return OPTIONS;
    default: return OTHER;
  }
}

function routeFor(url) {
  if (url.length > maxRouteUrl) return;
  // Retain the whole suffix so a query or trailing slash cannot match a route.
  const start = url.indexOf("/", authorityEnd);
  if (start >= 0) return ROUTES[url.slice(start)];
}

function isHealthRoute(url) {
  return url.length <= maxRouteUrl && url.endsWith(HEALTH_PATH)
    && url.indexOf("/", authorityEnd) === url.length - HEALTH_PATH.length;
}

function preflight(policy, headers, rule) {
  const index = rule === MODELS ? 0 : rule === CHAT ? 1 : 2;
  const method = methodId(headers.get("access-control-request-method"));
  const requested = headers.get("access-control-request-headers");
  const decision = check_preflight(rule, method, preflightAllows(index, requested));
  return decision === ALLOW ? preflightResponse(policy, index) : errorResponse(decision, policy, true);
}

function bodyLength(value) {
  if (value === null) return -1;
  // Eight digits cover every accepted length, with room for leading zeros.
  if (value.length <= 8) {
    let index = value.charCodeAt(0) === 43 ? 1 : 0;
    if (index === value.length) return NaN;
    let bytes = 0;
    for (; index < value.length; index++) {
      const digit = value.charCodeAt(index) - 48;
      if (digit < 0 || digit > 9) return NaN;
      bytes = bytes * 10 + digit;
    }
    return bytes;
  }
  if (!decimal.test(value)) return NaN;
  const bytes = Number(value);
  if (bytes < 2 ** 64) return bytes;
  // Number can round values close to the u64 boundary.
  const digits = value.replace(/^\+?0*/, "");
  return digits.length === 20 && digits <= "18446744073709551615" ? bytes : NaN;
}

function providerRequest(request, headers, rule, url, policy) {
  // Keep string parsing in the host and pass only its results to Rust.
  const authorization = headers.get("authorization");
  let flags = authorization !== null && bearer.test(authorization) ? AUTHORIZED : 0;
  let bytes = NaN;
  let session;
  let body;

  if (flags && rule >= CHAT) {
    const type = headers.get("content-type");
    const jsonType = type === "application/json" || (type !== null && json.test(type));
    if (jsonType && !headers.has("content-encoding")) {
      flags |= JSON_BODY;
      bytes = bodyLength(headers.get("content-length"));
    }
  }
  if (bytes > 0 && bytes <= MAX_BODY_BYTES) {
    if (rule >= OPTIONAL_SESSION) {
      session = headers.get(sessionName);
      if (session !== null) {
        flags |= SESSION_PRESENT;
        if (sessionPattern.test(session)) flags |= SESSION_VALID;
      }
    }
    body = request.body;
    if (body !== null) flags |= BODY_PRESENT;
  }

  const decision = check_request(rule, flags, bytes);
  if (decision !== ALLOW) return errorResponse(decision, policy);
  const outgoing = {authorization};
  if (rule >= CHAT) outgoing["content-type"] = "application/json";
  if (session != null) outgoing[sessionName] = session;
  return relay(url, {
    method: rule === MODELS ? "GET" : "POST",
    headers: outgoing,
    body,
    signal: request.signal,
    redirect: "manual",
    cache: "no-store",
  }, policy);
}

function relay(url, init, policy) {
  try {
    const pending = fetch(url, init);
    const callbacks = policy.relay ??= relayCallbacks(policy);
    return pending.then(callbacks.success, callbacks.failure);
  } catch {
    return finish(undefined, policy);
  }
}

function relayCallbacks(policy) {
  // Each callback retains only the origin's response templates while fetch runs.
  return {
    success: (upstream) => finish(upstream, policy),
    failure: () => finish(undefined, policy),
  };
}

function finish(upstream, policy) {
  const status = upstream?.status ?? 0;
  const decision = check_response(status);
  if (decision === ALLOW) return forwardResponse(upstream, status, policy);
  // Stop reading rejected upstream responses as soon as their status arrives.
  upstream?.body?.cancel().catch(ignoreCancellationError);
  return errorResponse(decision, policy);
}

function ignoreCancellationError() {
  // The upstream response has already been discarded.
}

export default {
  fetch(request, {WORKBENCH_PROXY_ORIGIN: origin}) {
    const method = methodId(request.method);
    const headers = request.headers;
    const originState = classifyOrigin(origin, headers.get("origin"));
    const route = originState === ORIGIN_ALLOWED ? routeFor(request.url) : undefined;
    const rule = route?.[0] ?? (method === GET && isHealthRoute(request.url) ? HEALTH_ROUTE : UNKNOWN_ROUTE);
    const decision = select(rule, method, originState);
    if (decision === HEALTH) return health ??= new Response(null, {status: 204});
    if (decision <= DENIED_ORIGIN && decision > HEALTH) return errorResponse(decision);
    const policy = policyFor(origin);
    if (decision === PREFLIGHT) return preflight(policy, headers, rule);
    if (decision !== ALLOW) return errorResponse(decision, policy, method === OPTIONS);
    return providerRequest(request, headers, rule, route[1], policy);
  },
};
