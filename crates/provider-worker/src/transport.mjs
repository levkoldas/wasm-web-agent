import {REJECTIONS} from "./manifest.mjs";

const vary = "Origin, Access-Control-Request-Method, Access-Control-Request-Headers";
const allowMethods = ["GET", "POST", "POST"];
const allowNames = [
  "authorization",
  "authorization, content-type",
  "authorization, content-type, x-opencode-session",
];
const compactNames = allowNames.map((names) => names.replaceAll(", ", ","));
const patterns = [];

let cachedPolicy;

export function policyFor(origin) {
  if (cachedPolicy?.origin === origin) return cachedPolicy;
  const common = {
    "access-control-allow-origin": origin,
    "vary": "Origin",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox",
  };
  const policy = {
    origin,
    common,
    preflight: [],
    relay: undefined,
    forward: undefined,
    error: undefined,
    preflightError: undefined,
  };
  // Only the deployment binding is cached. A different binding gets its own
  // response templates without changing the isolate's permanent footprint.
  cachedPolicy ??= policy;
  return policy;
}

export function preflightAllows(index, requested) {
  const names = allowNames[index];
  if (requested === null || requested === names || requested === compactNames[index]) return true;
  let pattern = patterns[index];
  if (!pattern) {
    const name = "(?:" + names.replaceAll(", ", "|") + ")";
    pattern = patterns[index] = new RegExp("^\\s*" + name + "(?:\\s*,\\s*" + name + ")*\\s*$", "i");
  }
  return pattern.test(requested);
}

export function preflightResponse(policy, index) {
  return policy.preflight[index] ??= new Response(null, {
    status: 204,
    headers: {
      ...policy.common,
      vary,
      "access-control-allow-methods": allowMethods[index],
      "access-control-allow-headers": allowNames[index],
      "access-control-max-age": "600",
    },
  });
}

export function errorResponse(decision, policy, preflight = false) {
  const [status, body] = REJECTIONS[decision];
  if (!policy) return new Response(body, {status});
  const init = preflight
    ? (policy.preflightError ??= errorInit({...policy.common, vary}))
    : (policy.error ??= errorInit(policy.common));
  // Response copies the initialization fields synchronously.
  init.status = status;
  return new Response(body, init);
}

function errorInit(common) {
  return {headers: new Headers({...common, "content-type": "text/plain; charset=utf-8"})};
}

function copyHeader(source, destination, name) {
  const value = source.get(name);
  if (value !== null) destination.set(name, value);
}

export function forwardResponse(upstream, status, policy) {
  const init = policy.forward ??= {headers: new Headers({
    ...policy.common, "access-control-expose-headers": "Retry-After, X-Request-Id",
  })};
  init.status = status;
  const output = new Response(upstream.body, init);
  const source = upstream.headers;
  const destination = output.headers;
  copyHeader(source, destination, "content-type");
  copyHeader(source, destination, "content-encoding");
  copyHeader(source, destination, "retry-after");
  copyHeader(source, destination, "x-request-id");
  return output;
}
