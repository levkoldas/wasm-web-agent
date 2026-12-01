use axum::{
    body::{to_bytes, Body},
    extract::{Request, State},
    http::{header, HeaderMap, HeaderValue, Method, StatusCode, Uri},
    response::{IntoResponse, Response},
    Router,
};
use http_body::{Body as HttpBody, Frame, SizeHint};
use hyper_rustls::{HttpsConnector, HttpsConnectorBuilder};
use hyper_util::{
    client::legacy::{connect::HttpConnector, Client},
    rt::{TokioExecutor, TokioTimer},
};
use std::{
    env, io,
    net::SocketAddr,
    pin::Pin,
    sync::Arc,
    task::{Context, Poll},
    time::Duration,
};
use tokio::{
    net::TcpListener,
    sync::{OwnedSemaphorePermit, Semaphore},
    time::timeout,
};

const SESSION: &str = "x-opencode-session";
const MAX_BODY: usize = 8 * 1024 * 1024;
const MAX_IN_FLIGHT: usize = 16;

#[derive(Clone)]
struct Proxy {
    client: Client<HttpsConnector<HttpConnector>, Body>,
    origin: HeaderValue,
    permits: Arc<Semaphore>,
}

struct Route {
    upstream: &'static str,
    method: Method,
    needs_session: bool,
}

impl Route {
    fn for_path(path: &str) -> Option<Self> {
        let (upstream, method, needs_session) = match path {
            "/opencode/models" => (
                "https://opencode.ai/inference/v1/models",
                Method::GET,
                false,
            ),
            "/opencode/chat/completions" => (
                "https://opencode.ai/inference/openai/v1/chat/completions",
                Method::POST,
                false,
            ),
            "/opencode-go/models" => (
                "https://opencode.ai/inference/go/v1/models",
                Method::GET,
                false,
            ),
            "/opencode-go/chat/completions" => (
                "https://opencode.ai/inference/go/openai/v1/chat/completions",
                Method::POST,
                true,
            ),
            _ => return None,
        };
        Some(Self {
            upstream,
            method,
            needs_session,
        })
    }
}

// Keep the request slot until Hyper finishes or drops the downstream body.
struct StreamLease<B> {
    body: B,
    _permit: OwnedSemaphorePermit,
}

impl<B: HttpBody + Unpin> HttpBody for StreamLease<B> {
    type Data = B::Data;
    type Error = B::Error;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        context: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Self::Data>, Self::Error>>> {
        Pin::new(&mut self.body).poll_frame(context)
    }

    fn is_end_stream(&self) -> bool {
        self.body.is_end_stream()
    }

    fn size_hint(&self) -> SizeHint {
        self.body.size_hint()
    }
}

async fn dispatch(State(proxy): State<Proxy>, request: Request) -> Response {
    if request.headers().get(header::ORIGIN) != Some(&proxy.origin) {
        return (StatusCode::FORBIDDEN, "Origin is not allowed").into_response();
    }
    let preflight = request.method() == Method::OPTIONS;
    let mut response = match Route::for_path(request.uri().path()) {
        Some(route) if request.uri().query().is_none() => {
            if preflight {
                preflight_response(request.headers(), &route)
            } else if route.method == *request.method() {
                forward(&proxy, route, request).await
            } else {
                (StatusCode::METHOD_NOT_ALLOWED, "Method is not allowed").into_response()
            }
        }
        _ => (StatusCode::NOT_FOUND, "Unknown proxy route").into_response(),
    };
    let headers = response.headers_mut();
    headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, proxy.origin.clone());
    headers.insert(
        header::VARY,
        HeaderValue::from_static(if preflight {
            "Origin, Access-Control-Request-Method, Access-Control-Request-Headers"
        } else {
            "Origin"
        }),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static("default-src 'none'; sandbox"),
    );
    response
}

fn preflight_response(headers: &HeaderMap, route: &Route) -> Response {
    let requested = headers.get(header::ACCESS_CONTROL_REQUEST_METHOD);
    if requested.and_then(|value| value.to_str().ok()) != Some(route.method.as_str()) {
        return (StatusCode::METHOD_NOT_ALLOWED, "Method is not allowed").into_response();
    }
    if let Some(value) = headers.get(header::ACCESS_CONTROL_REQUEST_HEADERS) {
        let allowed = value.to_str().is_ok_and(|list| {
            list.split(',').all(|name| {
                ["authorization", "content-type", SESSION]
                    .iter()
                    .any(|allowed| name.trim().eq_ignore_ascii_case(allowed))
            })
        });
        if !allowed {
            return (StatusCode::BAD_REQUEST, "Request header is not allowed").into_response();
        }
    }
    let mut response = StatusCode::NO_CONTENT.into_response();
    let headers = response.headers_mut();
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        HeaderValue::from_static(if route.method == Method::GET {
            "GET"
        } else {
            "POST"
        }),
    );
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_HEADERS,
        HeaderValue::from_static("Authorization, Content-Type, X-OpenCode-Session"),
    );
    headers.insert(
        header::ACCESS_CONTROL_MAX_AGE,
        HeaderValue::from_static("600"),
    );
    response
}

async fn forward(proxy: &Proxy, route: Route, request: Request) -> Response {
    let (parts, body) = request.into_parts();
    let Some(mut authorization) = parts
        .headers
        .get(header::AUTHORIZATION)
        .filter(|value| {
            value
                .to_str()
                .ok()
                .and_then(|text| text.split_once(' '))
                .is_some_and(|(scheme, key)| {
                    scheme.eq_ignore_ascii_case("bearer")
                        && (1..=1024).contains(&key.len())
                        && key.bytes().all(|byte| byte.is_ascii_graphic())
                })
        })
        .cloned()
    else {
        return (
            StatusCode::UNAUTHORIZED,
            "An OpenCode bearer key is required",
        )
            .into_response();
    };
    authorization.set_sensitive(true);
    let session = parts.headers.get(SESSION);
    let invalid_session = session.is_some_and(|value| {
        !value
            .to_str()
            .ok()
            .and_then(|text| text.strip_prefix("ses_"))
            .is_some_and(|id| {
                (1..=124).contains(&id.len())
                    && id
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
            })
    });
    if invalid_session || (route.needs_session && session.is_none()) {
        return (
            StatusCode::BAD_REQUEST,
            "A valid OpenCode session ID is required",
        )
            .into_response();
    }
    let is_post = route.method == Method::POST;
    if is_post
        && !parts
            .headers
            .get(header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .and_then(|text| text.split(';').next())
            .is_some_and(|kind| kind.trim().eq_ignore_ascii_case("application/json"))
    {
        return (
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "Expected application/json",
        )
            .into_response();
    }
    let Ok(permit) = proxy.permits.clone().try_acquire_owned() else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            [(header::RETRY_AFTER, "2")],
            "Proxy is busy",
        )
            .into_response();
    };
    let body = if is_post {
        match timeout(Duration::from_secs(15), to_bytes(body, MAX_BODY)).await {
            Ok(Ok(bytes)) => Body::from(bytes),
            Ok(Err(_)) => {
                return (
                    StatusCode::PAYLOAD_TOO_LARGE,
                    "Request exceeds the 8 MiB limit",
                )
                    .into_response()
            }
            Err(_) => {
                return (StatusCode::REQUEST_TIMEOUT, "Timed out reading request").into_response()
            }
        }
    } else {
        Body::empty()
    };
    let mut upstream = Request::new(body);
    *upstream.method_mut() = route.method;
    *upstream.uri_mut() = Uri::from_static(route.upstream);
    let headers = upstream.headers_mut();
    headers.insert(header::AUTHORIZATION, authorization);
    if is_post {
        headers.insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/json"),
        );
        if let Some(value) = session {
            headers.insert(SESSION, value.clone());
        }
    }

    let response = match timeout(Duration::from_secs(120), proxy.client.request(upstream)).await {
        Ok(Ok(response)) if !response.status().is_redirection() => response,
        Ok(_) => return (StatusCode::BAD_GATEWAY, "OpenCode could not be reached").into_response(),
        Err(_) => {
            return (
                StatusCode::GATEWAY_TIMEOUT,
                "OpenCode did not respond in time",
            )
                .into_response()
        }
    };
    let (parts, body) = response.into_parts();
    let mut result = Response::new(Body::new(StreamLease {
        body,
        _permit: permit,
    }));
    *result.status_mut() = parts.status;
    for field in [
        header::CONTENT_TYPE,
        header::CONTENT_ENCODING,
        header::RETRY_AFTER,
    ] {
        if let Some(value) = parts.headers.get(&field) {
            result.headers_mut().insert(field, value.clone());
        }
    }
    result
}

fn parse_origin(value: &str) -> io::Result<HeaderValue> {
    let invalid = || {
        io::Error::new(
            io::ErrorKind::InvalidInput,
            "WORKBENCH_PROXY_ORIGIN must be an HTTPS origin or a loopback HTTP origin",
        )
    };
    let uri: Uri = value.parse().map_err(|_| invalid())?;
    let scheme = uri.scheme_str().ok_or_else(invalid)?;
    let authority = uri.authority().ok_or_else(invalid)?;
    if authority.as_str().contains('@')
        || value != format!("{scheme}://{authority}")
        || !(scheme == "https"
            || (scheme == "http"
                && matches!(authority.host(), "127.0.0.1" | "[::1]" | "localhost")))
    {
        return Err(invalid());
    }
    HeaderValue::from_str(value).map_err(|_| invalid())
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let origin = parse_origin(&env::var("WORKBENCH_PROXY_ORIGIN")?)?;
    let address: SocketAddr = env::var("WORKBENCH_PROXY_BIND")
        .unwrap_or_else(|_| "127.0.0.1:8787".to_owned())
        .parse()?;
    let mut connector = HttpConnector::new();
    connector.enforce_http(false);
    connector.set_connect_timeout(Some(Duration::from_secs(10)));
    connector.set_nodelay(true);
    let https = HttpsConnectorBuilder::new()
        .with_webpki_roots()
        .https_only()
        .enable_http1()
        .enable_http2()
        .wrap_connector(connector);
    let client = Client::builder(TokioExecutor::new())
        .pool_timer(TokioTimer::new())
        .pool_idle_timeout(Duration::from_secs(90))
        .pool_max_idle_per_host(4)
        .retry_canceled_requests(false)
        .build(https);
    let state = Proxy {
        client,
        origin,
        permits: Arc::new(Semaphore::new(MAX_IN_FLIGHT)),
    };
    let app = Router::new()
        .route(
            "/healthz",
            axum::routing::get(|| async { StatusCode::NO_CONTENT }),
        )
        .fallback(dispatch)
        .with_state(state);
    let listener = TcpListener::bind(address).await?;
    eprintln!("OpenCode proxy listening on {}", listener.local_addr()?);
    axum::serve(listener, app).await?;
    Ok(())
}
