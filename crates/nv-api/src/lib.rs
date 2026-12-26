//! The typed REST client for today's server (server/routes/, the Rust side of src/api.ts).
//!
//! Sessions work as in the web app: a short-lived access token kept in memory and a rotating
//! refresh token the app stores securely (`Client::session_refresh_token`). The access token is
//! refreshed shortly before it expires and once after a 401; safe requests (GET) are retried on
//! network errors and 502/503/504; writes are never retried, so they can't apply twice.
//!
//! The client is blocking: the core calls it from its own threads, never the UI thread.

mod access_requests;
mod account;
mod admin;
mod catchup;
pub mod core_orgs;
mod files;
mod inbox;
mod locks;
pub mod oidc;
mod placement;
mod saved_views;
mod share;
mod templates;
mod tree;
pub mod types;
mod unified;
mod versions;
mod workspace_admin;
mod workspace_look;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::Engine;
use serde::de::DeserializeOwned;
use serde_json::{json, Value};

pub use access_requests::{AccessRequest, AccessRequests};
pub use admin::*;
pub use core_orgs::{
    core_role, notivelo_role, CoreInvitation, CoreReply, CoreRequest, MemberOrgInfo, Roster,
    WorkspaceOrg,
};
pub use files::{sign_file_name, sign_upload_path, MAX_UPLOAD_BYTES};
pub use oidc::{
    callback_params, native_platform, pkce_challenge, AuthConfig, OidcInfo, OidcStart, OIDC_PREFIX,
};
pub use placement::*;
pub use saved_views::legacy_view_query;
pub use types::*;
pub use unified::*;
pub use workspace_look::{WorkspaceLook, WorkspaceLooks};

/// Why a request failed.
#[derive(Debug, Clone, PartialEq)]
pub enum ApiError {
    /// The server couldn't be reached (offline, DNS, TLS, timeout).
    Network(String),
    /// The server answered with an error.
    Http {
        status: u16,
        message: String,
        /// Stable machine-readable code, e.g. `email_unverified`.
        code: Option<String>,
        /// The server's request id (X-Request-Id), to match a report with its log.
        request_id: Option<String>,
    },
    /// No session, or the refresh token was rejected: sign in again.
    SignedOut,
    /// The answer wasn't what this client expects.
    Decode(String),
}

impl std::fmt::Display for ApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ApiError::Network(e) => write!(f, "network error: {e}"),
            ApiError::Http {
                status, message, ..
            } => write!(f, "{message} ({status})"),
            ApiError::SignedOut => write!(f, "signed out"),
            ApiError::Decode(e) => write!(f, "unexpected response: {e}"),
        }
    }
}
impl std::error::Error for ApiError {}

/// One HTTP exchange, as the transport sees it.
#[derive(Clone, PartialEq)]
pub struct Request {
    pub method: &'static str,
    pub url: String,
    pub bearer: Option<String>,
    pub body: Option<String>,
}

/// `Debug` shows neither the token nor the body: bodies carry passwords (sign-in, the
/// locked-notes password), so a request can be printed or logged without leaking them.
impl std::fmt::Debug for Request {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Request")
            .field("method", &self.method)
            .field("url", &self.url)
            .field("bearer", &self.bearer.as_ref().map(|_| "<hidden>"))
            .field(
                "body",
                &self.body.as_ref().map(|b| format!("<{} bytes>", b.len())),
            )
            .finish()
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Response {
    pub status: u16,
    pub body: String,
    pub request_id: Option<String>,
}

/// A file upload: raw bytes, `Content-Type: application/octet-stream`, the name in `X-Filename`.
/// `Debug` shows the size, not the bytes.
#[derive(Clone, PartialEq)]
pub struct UploadRequest<'a> {
    pub url: String,
    pub bearer: Option<String>,
    /// The URI-encoded original file name (the `X-Filename` header).
    pub filename: String,
    pub data: &'a [u8],
}

impl std::fmt::Debug for UploadRequest<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("UploadRequest")
            .field("url", &self.url)
            .field("bearer", &self.bearer.as_ref().map(|_| "<hidden>"))
            .field("filename", &self.filename)
            .field("data", &format!("<{} bytes>", self.data.len()))
            .finish()
    }
}

/// A GET whose answer is bytes (an uploaded file at its signed link).
#[derive(Debug, Clone, PartialEq)]
pub struct DownloadRequest {
    pub url: String,
}

/// A GET with the session's bearer token whose answer is bytes (`GET /me/export`).
#[derive(Clone, PartialEq)]
pub struct AuthedDownloadRequest {
    pub url: String,
    pub bearer: String,
}

impl std::fmt::Debug for AuthedDownloadRequest {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AuthedDownloadRequest")
            .field("url", &self.url)
            .field("bearer", &"<hidden>")
            .finish()
    }
}

/// The answer to an `AuthedDownloadRequest`: the body (JSON text for an error) and the headers
/// that name the file.
#[derive(Clone, PartialEq)]
pub struct AuthedDownloadResponse {
    pub status: u16,
    pub body: Vec<u8>,
    pub content_disposition: Option<String>,
    pub request_id: Option<String>,
}

impl std::fmt::Debug for AuthedDownloadResponse {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AuthedDownloadResponse")
            .field("status", &self.status)
            .field("body", &format!("<{} bytes>", self.body.len()))
            .field("content_disposition", &self.content_disposition)
            .finish()
    }
}

#[derive(Clone, PartialEq)]
pub struct BinaryResponse {
    pub status: u16,
    pub body: Vec<u8>,
    /// The `Content-Type` header, parameters included.
    pub content_type: Option<String>,
}

impl std::fmt::Debug for BinaryResponse {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("BinaryResponse")
            .field("status", &self.status)
            .field("body", &format!("<{} bytes>", self.body.len()))
            .field("content_type", &self.content_type)
            .finish()
    }
}

/// Sends requests. `UreqTransport` in the apps; tests use a scripted one.
pub trait Transport: Send + Sync {
    /// Err only when no response arrived (network error).
    fn send(&self, req: &Request) -> Result<Response, String>;

    /// As `send`, giving up after `timeout` (none: the transport's own limit). Transports that
    /// script calls leave this alone.
    fn send_within(&self, req: &Request, _timeout: Option<Duration>) -> Result<Response, String> {
        self.send(req)
    }

    /// Upload raw bytes (the answer is JSON, as for `send`). Transports that only script JSON
    /// calls leave this alone.
    fn upload(&self, _req: &UploadRequest<'_>) -> Result<Response, String> {
        Err("this transport cannot upload files".into())
    }

    /// POST `application/x-www-form-urlencoded` to an absolute URL (the Universal Core's token and
    /// revocation endpoints, `oidc.rs`). Err only when no response arrived.
    fn send_form(&self, _url: &str, _form: &str) -> Result<Response, String> {
        Err("this transport cannot post forms".into())
    }

    /// A call to the identity core's `/v1` (membership writes, `core_orgs.rs`): any method, extra
    /// headers (`Idempotency-Key`, `If-Match`), the `Retry-After` header back. Err only when no
    /// response arrived.
    fn send_core(&self, _req: &CoreRequest) -> Result<CoreReply, String> {
        Err("this transport cannot call the identity core".into())
    }

    /// GET bytes. Err only when no response arrived.
    fn download(&self, _req: &DownloadRequest) -> Result<BinaryResponse, String> {
        Err("this transport cannot download files".into())
    }

    /// GET bytes with a bearer token. Err only when no response arrived.
    fn download_authed(
        &self,
        _req: &AuthedDownloadRequest,
    ) -> Result<AuthedDownloadResponse, String> {
        Err("this transport cannot download files".into())
    }
}

/// The biggest file the transport will read back (the server's upload limit plus a little).
const MAX_DOWNLOAD_BYTES: u64 = 26 * 1024 * 1024;
/// The biggest "Export my data" zip the transport will read back.
const MAX_EXPORT_BYTES: u64 = 512 * 1024 * 1024;
/// Uploads and downloads of up to 25 MB get longer than JSON calls.
const FILE_TIMEOUT: Duration = Duration::from_secs(180);
/// Resolving the host and opening the connection, each.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// A whole request while the device says it has no network (`Client::set_reachable(false)`).
const UNREACHABLE_TIMEOUT: Duration = Duration::from_secs(8);
/// A whole `/auth/refresh` (the apps wait on it at launch, in the background).
const REFRESH_TIMEOUT: Duration = Duration::from_secs(15);
/// The Universal Core's token endpoint: a refresh answer is waited for, not abandoned. The core has
/// no reuse grace, so an abandoned answer whose rotation went through signs the user out at the next
/// refresh (docs/design/core-contract-review.md R1).
const CORE_FORM_TIMEOUT: Duration = Duration::from_secs(30);
/// A failed try that took longer than this was a stalled network: not tried again.
const STALLED: Duration = Duration::from_secs(5);

/// Told the new refresh token each time it changes (`Client::set_on_rotated`).
pub type OnRotated = Arc<dyn Fn(&str) + Send + Sync>;

/// HTTP over ureq with rustls (ring), certificates checked by the system's verifier.
pub struct UreqTransport {
    agent: ureq::Agent,
}

impl Default for UreqTransport {
    fn default() -> Self {
        let tls = ureq::tls::TlsConfig::builder()
            .provider(ureq::tls::TlsProvider::Rustls)
            .root_certs(ureq::tls::RootCerts::PlatformVerifier)
            .unversioned_rustls_crypto_provider(Arc::new(rustls::crypto::ring::default_provider()))
            .build();
        let agent = ureq::Agent::config_builder()
            .tls_config(tls)
            .http_status_as_error(false)
            .timeout_global(Some(Duration::from_secs(30)))
            // A network that resolves or connects this slowly is as good as down: say so early.
            .timeout_resolve(Some(CONNECT_TIMEOUT))
            .timeout_connect(Some(CONNECT_TIMEOUT))
            .user_agent(concat!("notivelo-core/", env!("CARGO_PKG_VERSION")))
            .build()
            .into();
        UreqTransport { agent }
    }
}

/// A request with its own time limit (none: the agent's).
fn within<B>(r: ureq::RequestBuilder<B>, timeout: Option<Duration>) -> ureq::RequestBuilder<B> {
    match timeout {
        Some(t) => r.config().timeout_global(Some(t)).build(),
        None => r,
    }
}

impl Transport for UreqTransport {
    fn send(&self, req: &Request) -> Result<Response, String> {
        self.send_within(req, None)
    }

    fn send_within(&self, req: &Request, timeout: Option<Duration>) -> Result<Response, String> {
        let auth = req.bearer.as_ref().map(|t| format!("Bearer {t}"));
        let res = match (req.method, &req.body) {
            ("GET", _) => {
                let mut r = within(self.agent.get(&req.url), timeout);
                if let Some(a) = &auth {
                    r = r.header("Authorization", a);
                }
                r.call()
            }
            (m, body) => {
                let mut r = match m {
                    "POST" => within(self.agent.post(&req.url), timeout),
                    "PATCH" => within(self.agent.patch(&req.url), timeout),
                    "PUT" => within(self.agent.put(&req.url), timeout),
                    _ => {
                        let mut r = within(self.agent.delete(&req.url), timeout);
                        if let Some(a) = &auth {
                            r = r.header("Authorization", a);
                        }
                        // A DELETE with a body (DELETE /auth/account takes the password).
                        if let Some(b) = body {
                            return finish(
                                r.force_send_body()
                                    .header("Content-Type", "application/json")
                                    .send(b.as_str()),
                            );
                        }
                        return finish(r.call());
                    }
                };
                if let Some(a) = &auth {
                    r = r.header("Authorization", a);
                }
                r.header("Content-Type", "application/json")
                    .send(body.as_deref().unwrap_or("{}"))
            }
        };
        finish(res)
    }

    fn send_form(&self, url: &str, form: &str) -> Result<Response, String> {
        finish(
            within(self.agent.post(url), Some(CORE_FORM_TIMEOUT))
                .header("Content-Type", "application/x-www-form-urlencoded")
                .header("Accept", "application/json")
                .send(form),
        )
    }

    fn send_core(&self, req: &CoreRequest) -> Result<CoreReply, String> {
        let auth = format!("Bearer {}", req.bearer);
        let res = if req.method == "GET" {
            let mut r = within(self.agent.get(&req.url), Some(CORE_FORM_TIMEOUT))
                .header("Authorization", &auth)
                .header("Accept", "application/json");
            for (k, v) in &req.headers {
                r = r.header(k.as_str(), v.as_str());
            }
            r.call()
        } else if req.method == "DELETE" && req.body.is_none() {
            let mut r = within(self.agent.delete(&req.url), Some(CORE_FORM_TIMEOUT))
                .header("Authorization", &auth)
                .header("Accept", "application/json");
            for (k, v) in &req.headers {
                r = r.header(k.as_str(), v.as_str());
            }
            r.call()
        } else {
            let mut r = match req.method {
                "PATCH" => within(self.agent.patch(&req.url), Some(CORE_FORM_TIMEOUT)),
                "PUT" => within(self.agent.put(&req.url), Some(CORE_FORM_TIMEOUT)),
                "DELETE" => {
                    within(self.agent.delete(&req.url), Some(CORE_FORM_TIMEOUT)).force_send_body()
                }
                _ => within(self.agent.post(&req.url), Some(CORE_FORM_TIMEOUT)),
            }
            .header("Authorization", &auth)
            .header("Accept", "application/json")
            .header("Content-Type", "application/json");
            for (k, v) in &req.headers {
                r = r.header(k.as_str(), v.as_str());
            }
            r.send(req.body.as_deref().unwrap_or("{}"))
        };
        let mut res = res.map_err(|e| e.to_string())?;
        let header = |h: &str| {
            res.headers()
                .get(h)
                .and_then(|v| v.to_str().ok())
                .map(String::from)
        };
        let retry_after = header("retry-after").and_then(|v| v.trim().parse().ok());
        let request_id = header("x-request-id");
        let status = res.status().as_u16();
        let body = res.body_mut().read_to_string().map_err(|e| e.to_string())?;
        Ok(CoreReply {
            status,
            body,
            retry_after,
            request_id,
        })
    }

    fn upload(&self, req: &UploadRequest<'_>) -> Result<Response, String> {
        let mut r = self
            .agent
            .post(&req.url)
            .config()
            .timeout_global(Some(FILE_TIMEOUT))
            .build();
        if let Some(a) = &req.bearer {
            r = r.header("Authorization", format!("Bearer {a}"));
        }
        finish(
            r.header("Content-Type", "application/octet-stream")
                .header("X-Filename", &req.filename)
                .send(req.data),
        )
    }

    fn download(&self, req: &DownloadRequest) -> Result<BinaryResponse, String> {
        let mut res = self
            .agent
            .get(&req.url)
            .config()
            .timeout_global(Some(FILE_TIMEOUT))
            .build()
            .call()
            .map_err(|e| e.to_string())?;
        let status = res.status().as_u16();
        let content_type = res
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .map(String::from);
        let body = res
            .body_mut()
            .with_config()
            .limit(MAX_DOWNLOAD_BYTES)
            .read_to_vec()
            .map_err(|e| e.to_string())?;
        Ok(BinaryResponse {
            status,
            body,
            content_type,
        })
    }

    fn download_authed(
        &self,
        req: &AuthedDownloadRequest,
    ) -> Result<AuthedDownloadResponse, String> {
        let mut res = self
            .agent
            .get(&req.url)
            .config()
            .timeout_global(Some(FILE_TIMEOUT))
            .build()
            .header("Authorization", format!("Bearer {}", req.bearer))
            .call()
            .map_err(|e| e.to_string())?;
        let status = res.status().as_u16();
        let header = |h: &str| {
            res.headers()
                .get(h)
                .and_then(|v| v.to_str().ok())
                .map(String::from)
        };
        let content_disposition = header("content-disposition");
        let request_id = header("x-request-id");
        let body = res
            .body_mut()
            .with_config()
            .limit(MAX_EXPORT_BYTES)
            .read_to_vec()
            .map_err(|e| e.to_string())?;
        Ok(AuthedDownloadResponse {
            status,
            body,
            content_disposition,
            request_id,
        })
    }
}

fn finish(res: Result<ureq::http::Response<ureq::Body>, ureq::Error>) -> Result<Response, String> {
    let mut res = res.map_err(|e| e.to_string())?;
    let request_id = res
        .headers()
        .get("x-request-id")
        .and_then(|v| v.to_str().ok())
        .map(String::from);
    let status = res.status().as_u16();
    let body = res.body_mut().read_to_string().map_err(|e| e.to_string())?;
    Ok(Response {
        status,
        body,
        request_id,
    })
}

struct Tokens {
    access: Option<(String, Instant)>,
    refresh: Option<String>,
    user: Option<User>,
}

/// A client for one server.
pub struct Client {
    base: String,
    transport: Box<dyn Transport>,
    tokens: Mutex<Tokens>,
    /// Serialises refreshes: two must never spend the same refresh token.
    refreshing: Mutex<()>,
    /// Keys for signing file links (`files.rs`).
    file_keys: Mutex<files::FileKeys>,
    /// Hears every new refresh token, at once (sign-in, restore, every refresh on any thread).
    on_rotated: Mutex<Option<OnRotated>>,
    /// The device says it has a network path (`set_reachable`). False: one short try per request.
    reachable: AtomicBool,
    /// Universal Core sign-in in progress, and the core's endpoints (`oidc.rs`).
    oidc: oidc::OidcState,
}

const RETRYABLE: [u16; 3] = [502, 503, 504];

impl Client {
    /// `base` is the server's origin, e.g. `https://app.notiveloapp.com`.
    pub fn new(base: &str) -> Client {
        Client::with_transport(base, Box::new(UreqTransport::default()))
    }

    pub fn with_transport(base: &str, transport: Box<dyn Transport>) -> Client {
        Client {
            base: base.trim_end_matches('/').to_string(),
            transport,
            tokens: Mutex::new(Tokens {
                access: None,
                refresh: None,
                user: None,
            }),
            refreshing: Mutex::new(()),
            file_keys: Default::default(),
            on_rotated: Mutex::new(None),
            reachable: AtomicBool::new(true),
            oidc: Default::default(),
        }
    }

    /// Hear every new refresh token the moment it arrives (none: stop). Called on the thread
    /// that refreshed (a live page's own thread too), possibly while other refreshes wait: keep
    /// it short (write the token to secure storage) and don't call back into this client.
    pub fn set_on_rotated(&self, f: Option<OnRotated>) {
        *self.on_rotated.lock().unwrap() = f;
    }

    /// What the device says about its network (Apple's `NWPathMonitor`, Windows'
    /// `NetworkInformation`). While false, every request is tried once with a short time limit,
    /// so callers learn "offline" in seconds, not minutes. True by default.
    pub fn set_reachable(&self, reachable: bool) {
        self.reachable.store(reachable, Ordering::SeqCst);
    }

    pub fn is_reachable(&self) -> bool {
        self.reachable.load(Ordering::SeqCst)
    }

    /// Take a kept sign-in without asking the server (offline at launch): the refresh token and
    /// the user as last seen. Nothing is checked; the first call that needs the server refreshes
    /// the session (`SignedOut` if the token no longer works). A session already held is kept.
    pub fn resume_unchecked(&self, refresh_token: &str, user: User) {
        let mut t = self.tokens.lock().unwrap();
        if t.refresh.is_none() {
            t.refresh = Some(refresh_token.to_string());
        }
        if t.user.is_none() {
            t.user = Some(user);
        }
    }

    pub fn base_url(&self) -> &str {
        &self.base
    }

    fn ws_base(&self) -> String {
        if let Some(rest) = self.base.strip_prefix("https://") {
            format!("wss://{rest}")
        } else if let Some(rest) = self.base.strip_prefix("http://") {
            format!("ws://{rest}")
        } else {
            self.base.clone()
        }
    }

    /// The collab socket's URL for a page (`ws(s)://…/collab/<page id>`).
    pub fn collab_url(&self, page_id: &str) -> String {
        format!("{}/collab/{}", self.ws_base(), encode_component(page_id))
    }

    /// The live events socket's URL (`ws(s)://…/api/events`, server/events.ts).
    pub fn events_url(&self) -> String {
        format!("{}/api/events", self.ws_base())
    }

    /// Take a new session. The app hears a rotated refresh token *before* the session is
    /// installed: nothing (no request, no other thread waiting on `refreshing`) can use the new
    /// access token until the new refresh token is in secure storage. Otherwise an app killed
    /// right after a refresh keeps the spent token, and the server's 60 s reuse check revokes
    /// the whole sign-in at the next launch.
    fn adopt(&self, s: &AuthSession) {
        let rotated =
            self.tokens.lock().unwrap().refresh.as_deref() != Some(s.refresh_token.as_str());
        if rotated {
            let f = self.on_rotated.lock().unwrap().clone();
            if let Some(f) = f {
                f(&s.refresh_token);
            }
        }
        let mut t = self.tokens.lock().unwrap();
        t.access = Some((
            s.access_token.clone(),
            Instant::now() + Duration::from_secs(s.expires_in),
        ));
        t.refresh = Some(s.refresh_token.clone());
        t.user = Some(s.user.clone());
    }

    /// Take new tokens (keeping the user) and hand a rotated refresh token to `on_rotated` at once:
    /// the "persist before use" step of a core refresh (`oidc.rs`).
    pub(crate) fn adopt_tokens(&self, access: &str, expires_in: u64, refresh: &str) {
        let rotated = {
            let mut t = self.tokens.lock().unwrap();
            let rotated = t.refresh.as_deref() != Some(refresh);
            t.refresh = Some(refresh.to_string());
            t.access = Some((
                access.to_string(),
                Instant::now() + Duration::from_secs(expires_in),
            ));
            rotated
        };
        if rotated {
            let f = self.on_rotated.lock().unwrap().clone();
            if let Some(f) = f {
                f(refresh);
            }
        }
    }

    /// Take a rotated refresh token (a refresh for another resource, `core_orgs.rs`): memory and
    /// `on_rotated` (secure storage) at once; the access token for our API stays as it is.
    pub(crate) fn adopt_refresh(&self, refresh: &str) {
        let rotated = {
            let mut t = self.tokens.lock().unwrap();
            let rotated = t.refresh.as_deref() != Some(refresh);
            t.refresh = Some(refresh.to_string());
            rotated
        };
        if rotated {
            let f = self.on_rotated.lock().unwrap().clone();
            if let Some(f) = f {
                f(refresh);
            }
        }
    }

    fn set_user(&self, u: &User) {
        self.tokens.lock().unwrap().user = Some(u.clone());
    }

    /// The signed-in user, if any.
    pub fn user(&self) -> Option<User> {
        self.tokens.lock().unwrap().user.clone()
    }

    /// The current refresh token, for the app to keep in secure storage (it rotates on every refresh).
    pub fn session_refresh_token(&self) -> Option<String> {
        self.tokens.lock().unwrap().refresh.clone()
    }

    fn send(
        &self,
        method: &'static str,
        path: &str,
        bearer: Option<String>,
        body: Option<&Value>,
    ) -> Result<Response, ApiError> {
        let req = Request {
            method,
            url: format!("{}/api{path}", self.base),
            bearer,
            body: body.map(|b| b.to_string()),
        };
        let reachable = self.is_reachable();
        let tries = if method == "GET" && reachable { 3 } else { 1 };
        let timeout = if !reachable {
            Some(UNREACHABLE_TIMEOUT)
        } else if path == "/auth/refresh" || path == "/auth/fork" {
            Some(REFRESH_TIMEOUT)
        } else {
            None
        };
        let mut i = 0;
        loop {
            let started = Instant::now();
            match self.transport.send_within(&req, timeout) {
                Ok(r) if i + 1 < tries && RETRYABLE.contains(&r.status) => {}
                Ok(r) => return Ok(r),
                // A stalled network: trying again would only stall again.
                Err(e) if i + 1 >= tries || started.elapsed() > STALLED => {
                    return Err(ApiError::Network(e));
                }
                Err(_) => {}
            }
            std::thread::sleep(Duration::from_millis(400 * 3u64.pow(i)));
            i += 1;
        }
    }

    fn decode<T: DeserializeOwned>(res: Response) -> Result<T, ApiError> {
        if !(200..300).contains(&res.status) {
            let data: Value = serde_json::from_str(&res.body).unwrap_or(Value::Null);
            return Err(ApiError::Http {
                status: res.status,
                message: data["error"]
                    .as_str()
                    .map(String::from)
                    .unwrap_or_else(|| format!("Request failed ({})", res.status)),
                code: data["code"].as_str().map(String::from),
                request_id: data["requestId"]
                    .as_str()
                    .map(String::from)
                    .or(res.request_id),
            });
        }
        serde_json::from_str(if res.body.is_empty() {
            "null"
        } else {
            &res.body
        })
        .map_err(|e| ApiError::Decode(e.to_string()))
    }

    fn auth_call(&self, path: &str, body: Value) -> Result<AuthSession, ApiError> {
        let s: AuthSession = Self::decode(self.send("POST", path, None, Some(&body))?)?;
        self.adopt(&s);
        Ok(s)
    }

    pub fn login(&self, email: &str, password: &str) -> Result<AuthSession, ApiError> {
        self.auth_call(
            "/auth/login",
            json!({ "email": email, "password": password }),
        )
    }

    /// Create an account (when the server allows sign-ups). Returns its first session.
    pub fn register(
        &self,
        name: &str,
        email: &str,
        password: &str,
    ) -> Result<AuthSession, ApiError> {
        self.register_invited(name, email, password, None)
    }

    /// Create an account, sending the emailed invite link's `{ token, proof }` (`/invite/<token>#e=<proof>`)
    /// when there is one: for the invited address the account then starts confirmed and has joined the
    /// workspace (`user.email_verified` is true). Any other address is confirmed by email as usual.
    pub fn register_invited(
        &self,
        name: &str,
        email: &str,
        password: &str,
        invite: Option<(&str, &str)>,
    ) -> Result<AuthSession, ApiError> {
        let mut body = json!({ "name": name, "email": email, "password": password });
        if let Some((token, proof)) = invite {
            body["invite"] = json!({ "token": token, "proof": proof });
        }
        self.auth_call("/auth/register", body)
    }

    /// Resume a stored sign-in: exchange its refresh token for a session. Under the refresh lock:
    /// if this client already holds a refresh token (`resume_unchecked`, or a refresh on another
    /// thread rotated it), that one is used, never the stored one, which may be the rotated-away
    /// token. Spending it again would be a reuse, and the core revokes the whole grant on reuse.
    pub fn restore(&self, refresh_token: &str) -> Result<AuthSession, ApiError> {
        let _one = self.refreshing.lock().unwrap();
        {
            let mut t = self.tokens.lock().unwrap();
            if t.refresh.is_none() {
                t.refresh = Some(refresh_token.to_string());
            }
        }
        self.refresh_locked()
    }

    /// Import another app's sign-in (POST /auth/fork): `old_refresh_token` is exchanged for a
    /// session on a NEW token family, and the old app's family is left alone, so both apps can
    /// keep refreshing. The old token is never held or spent by this client. `SignedOut` when our
    /// server rejects it (invalid, expired, revoked, or rotated over 60 s ago); a 429 is an
    /// ordinary `Http` error. Nothing this client already holds is cleared on a refusal.
    pub fn fork(&self, old_refresh_token: &str) -> Result<AuthSession, ApiError> {
        let _one = self.refreshing.lock().unwrap();
        let res = self.send(
            "POST",
            "/auth/fork",
            None,
            Some(&json!({ "refreshToken": old_refresh_token })),
        )?;
        if res.status == 401 && is_json_error(&res) {
            return Err(ApiError::SignedOut);
        }
        let s: AuthSession = Self::decode(res)?;
        self.adopt(&s);
        Ok(s)
    }

    /// Exchange the refresh token for a new session. `SignedOut` when it is rejected.
    pub fn refresh(&self) -> Result<AuthSession, ApiError> {
        let _one = self.refreshing.lock().unwrap();
        self.refresh_locked()
    }

    /// A refresh, with `refreshing` held.
    fn refresh_locked(&self) -> Result<AuthSession, ApiError> {
        let Some(token) = self.tokens.lock().unwrap().refresh.clone() else {
            return Err(ApiError::SignedOut);
        };
        // A Universal Core sign-in refreshes at the core (oidc.rs).
        if token.starts_with(OIDC_PREFIX) {
            return self.oidc_refresh_locked(&token);
        }
        let res = self.send(
            "POST",
            "/auth/refresh",
            None,
            Some(&json!({ "refreshToken": token })),
        )?;
        // Only our server's answer ends the sign-in: a 401 with its JSON error. A 401 page from
        // a proxy or captive portal is an ordinary `Http` error (the token is kept).
        if res.status == 401 && is_json_error(&res) {
            self.forget_if_current(&token);
            return Err(ApiError::SignedOut);
        }
        let s: AuthSession = Self::decode(res)?;
        self.adopt(&s);
        Ok(s)
    }

    /// Drop the session if `token` is still its refresh token (another thread may have rotated it).
    pub(crate) fn forget_if_current(&self, token: &str) {
        let mut t = self.tokens.lock().unwrap();
        if t.refresh.as_deref() == Some(token) {
            *t = Tokens {
                access: None,
                refresh: None,
                user: None,
            };
            drop(t);
            self.forget_core_token();
        }
    }

    /// Forget the session and revoke it on the server (best effort).
    pub fn logout(&self) {
        let refresh = {
            let mut t = self.tokens.lock().unwrap();
            let r = t.refresh.take();
            *t = Tokens {
                access: None,
                refresh: None,
                user: None,
            };
            r
        };
        *self.file_keys.lock().unwrap() = Default::default();
        self.forget_core_token();
        if let Some(r) = refresh.as_deref().filter(|r| r.starts_with(OIDC_PREFIX)) {
            self.oidc_logout(r);
            return;
        }
        if let Some(r) = refresh {
            let _ = self.send(
                "POST",
                "/auth/logout",
                None,
                Some(&json!({ "refreshToken": r })),
            );
        }
    }

    /// The access token if it has enough time left (and isn't `except`): 30 s for our own tokens,
    /// 2 minutes for a core sign-in, so a refresh that fails on a bad network is tried again while the
    /// old token still works rather than at the moment it is needed (core-contract-review.md R1).
    fn fresh_access(&self, except: Option<&str>) -> Option<String> {
        let t = self.tokens.lock().unwrap();
        let (tok, exp) = t.access.as_ref()?;
        let core = t
            .refresh
            .as_deref()
            .is_some_and(|r| r.starts_with(OIDC_PREFIX));
        let margin = Duration::from_secs(if core { 120 } else { 30 });
        (exp.saturating_duration_since(Instant::now()) > margin && Some(tok.as_str()) != except)
            .then(|| tok.clone())
    }

    /// The access token as held, however close to expiry (a core sign-in that can't refresh right
    /// now keeps using it until it really lapses).
    pub(crate) fn held_access(&self) -> Option<String> {
        let t = self.tokens.lock().unwrap();
        let (tok, exp) = t.access.as_ref()?;
        (exp.saturating_duration_since(Instant::now()) > Duration::from_secs(5))
            .then(|| tok.clone())
    }

    /// A valid access token, refreshed first when it has under 30 s left. Safe to call from
    /// several threads: one refreshes, the others wait for it and use its token.
    pub fn access_token(&self) -> Result<String, ApiError> {
        if let Some(t) = self.fresh_access(None) {
            return Ok(t);
        }
        let _one = self.refreshing.lock().unwrap();
        if let Some(t) = self.fresh_access(None) {
            return Ok(t);
        }
        match self.refresh_locked() {
            Ok(s) => Ok(s.access_token),
            // Offline (or the core is slow): an early refresh failed, but the token we hold still
            // works for a while. Use it; the next call tries again.
            Err(ApiError::Network(e)) => self.held_access().ok_or(ApiError::Network(e)),
            Err(e) => Err(e),
        }
    }

    /// A token to replace `rejected`, which the server refused (a collab socket closed with
    /// 4401): another one if a refresh since gave a newer token, else a refresh.
    pub fn access_token_replacing(&self, rejected: &str) -> Result<String, ApiError> {
        let _one = self.refreshing.lock().unwrap();
        if let Some(t) = self.fresh_access(Some(rejected)) {
            return Ok(t);
        }
        Ok(self.refresh_locked()?.access_token)
    }

    /// An authenticated request: refresh-and-retry once on 401.
    pub fn call<T: DeserializeOwned>(
        &self,
        method: &'static str,
        path: &str,
        body: Option<&Value>,
    ) -> Result<T, ApiError> {
        let used = self.access_token()?;
        let res = self.send(method, path, Some(used.clone()), body)?;
        // 401 means "refresh the token", except a device secret the server no longer accepts
        // (`device_revoked`): that is an answer, and sending it again would count as another
        // wrong try against the lockout. Single flight: if another thread refreshed meanwhile,
        // its token is used and nothing is refreshed twice.
        if res.status == 401 && !is_device_revoked(&res) {
            let token = self.access_token_replacing(&used)?;
            return Self::decode(self.send(method, path, Some(token), body)?);
        }
        Self::decode(res)
    }

    pub fn me(&self) -> Result<User, ApiError> {
        self.call("GET", "/me", None)
    }

    pub fn workspaces(&self) -> Result<Vec<Workspace>, ApiError> {
        self.call("GET", "/workspaces", None)
    }

    /// Notebooks, sections and pages of a workspace that the caller can see.
    pub fn tree(&self, workspace_id: &str) -> Result<Tree, ApiError> {
        self.call(
            "GET",
            &format!("/workspaces/{}/tree", encode_component(workspace_id)),
            None,
        )
    }

    /// The workspace's open tasks (and recently done ones), as the task views list them.
    pub fn tasks(&self, workspace_id: &str) -> Result<Vec<Task>, ApiError> {
        self.call(
            "GET",
            &format!("/workspaces/{}/tasks", encode_component(workspace_id)),
            None,
        )
    }

    pub fn create_task(&self, workspace_id: &str, task: &NewTask) -> Result<Task, ApiError> {
        let body = serde_json::to_value(task).map_err(|e| ApiError::Decode(e.to_string()))?;
        self.call(
            "POST",
            &format!("/workspaces/{}/tasks", encode_component(workspace_id)),
            Some(&body),
        )
    }

    /// Change some of a task's fields (shared/types.ts TaskPatch; `null` clears a field).
    pub fn update_task(&self, task_id: &str, patch: &Value) -> Result<Task, ApiError> {
        self.call(
            "PATCH",
            &format!("/tasks/{}", encode_component(task_id)),
            Some(patch),
        )
    }

    /// Change some of a task (PATCH /tasks/:id with the set fields; see `TaskPatch`). Answers
    /// with the task as the server now has it.
    pub fn patch_task(&self, task_id: &str, patch: &TaskPatch) -> Result<Task, ApiError> {
        self.update_task(task_id, &patch.to_value())
    }

    /// Done tasks older than the list's 30 days, newest first (GET /workspaces/:id/tasks/completed):
    /// at most 100 completed before (an ISO instant: the last one's `completed_at`).
    pub fn completed_tasks(
        &self,
        workspace_id: &str,
        before: Option<&str>,
    ) -> Result<Vec<Task>, ApiError> {
        let mut path = format!(
            "/workspaces/{}/tasks/completed",
            encode_component(workspace_id)
        );
        if let Some(b) = before {
            path.push_str(&format!("?before={}", encode_component(b)));
        }
        self.call("GET", &path, None)
    }

    /// The notes written under the task on its page, as Markdown (GET /tasks/:id/notes): bullets,
    /// checklists (`- [ ] x`) and so on, subtasks left out. Empty without notes or a page.
    pub fn task_notes(&self, task_id: &str) -> Result<String, ApiError> {
        let v: Value = self.call(
            "GET",
            &format!("/tasks/{}/notes", encode_component(task_id)),
            None,
        )?;
        Ok(v["markdown"].as_str().unwrap_or_default().to_string())
    }

    /// The workspace's tags, by name (GET /workspaces/:id/tags).
    pub fn tags(&self, workspace_id: &str) -> Result<Vec<Tag>, ApiError> {
        self.call(
            "GET",
            &format!("/workspaces/{}/tags", encode_component(workspace_id)),
            None,
        )
    }

    /// A tag by name (POST /workspaces/:id/tags; members). A name that exists (any case) returns
    /// that tag, a leading # is dropped, at most 40 characters. `color` is #rrggbb; none picks one.
    pub fn create_tag(
        &self,
        workspace_id: &str,
        name: &str,
        color: Option<&str>,
    ) -> Result<Tag, ApiError> {
        let mut body = json!({ "name": name });
        if let Some(c) = color {
            body["color"] = json!(c);
        }
        self.call(
            "POST",
            &format!("/workspaces/{}/tags", encode_component(workspace_id)),
            Some(&body),
        )
    }

    /// The workspace's teams and subteams (GET /workspaces/:id/teams).
    pub fn teams(&self, workspace_id: &str) -> Result<Vec<Team>, ApiError> {
        self.call(
            "GET",
            &format!("/workspaces/{}/teams", encode_component(workspace_id)),
            None,
        )
    }

    /// The workspace's members (GET /workspaces/:id/members; its pending invites, which only
    /// admins get, are left out).
    pub fn members(&self, workspace_id: &str) -> Result<Vec<Member>, ApiError> {
        let v: Value = self.call(
            "GET",
            &format!("/workspaces/{}/members", encode_component(workspace_id)),
            None,
        )?;
        let all: Vec<Member> = serde_json::from_value(v["members"].clone())
            .map_err(|e| ApiError::Decode(e.to_string()))?;
        // Members the identity core lists who have no Notivelo account yet (id null) can't be
        // assigned or shared with: left out here (`member_roster` has them).
        Ok(all.into_iter().filter(|m| !m.id.is_empty()).collect())
    }

    /// The caller's reminders on a task (GET /tasks/:id/reminders), oldest first.
    pub fn reminders(&self, task_id: &str) -> Result<Vec<Reminder>, ApiError> {
        self.call(
            "GET",
            &format!("/tasks/{}/reminders", encode_component(task_id)),
            None,
        )
    }

    /// Add a reminder to a task (POST /tasks/:id/reminders; at most 10 per task).
    pub fn add_reminder(&self, task_id: &str, spec: &ReminderSpec) -> Result<Reminder, ApiError> {
        let body = serde_json::to_value(spec).map_err(|e| ApiError::Decode(e.to_string()))?;
        self.call(
            "POST",
            &format!("/tasks/{}/reminders", encode_component(task_id)),
            Some(&body),
        )
    }

    /// Change a reminder (PATCH /reminders/:id).
    pub fn update_reminder(
        &self,
        reminder_id: &str,
        spec: &ReminderSpec,
    ) -> Result<Reminder, ApiError> {
        let body = serde_json::to_value(spec).map_err(|e| ApiError::Decode(e.to_string()))?;
        self.call(
            "PATCH",
            &format!("/reminders/{}", encode_component(reminder_id)),
            Some(&body),
        )
    }

    /// Remove a reminder (DELETE /reminders/:id).
    pub fn delete_reminder(&self, reminder_id: &str) -> Result<(), ApiError> {
        let _: Value = self.call(
            "DELETE",
            &format!("/reminders/{}", encode_component(reminder_id)),
            None,
        )?;
        Ok(())
    }

    /// Change a task's title (PATCH `{ title }`; the server trims it).
    pub fn set_task_title(&self, task_id: &str, title: &str) -> Result<Task, ApiError> {
        self.update_task(task_id, &json!({ "title": title }))
    }

    /// Delete a task (DELETE /tasks/:id); its subtasks go with it. A task that is already gone
    /// (or never reached the server) answers 404.
    pub fn delete_task(&self, task_id: &str) -> Result<(), ApiError> {
        let _: Value = self.call(
            "DELETE",
            &format!("/tasks/{}", encode_component(task_id)),
            None,
        )?;
        Ok(())
    }

    /// Full-text search over the workspace's pages and tasks (GET /workspaces/:id/search?q=&limit=).
    /// The server trims the query to 200 characters, matches each term as a prefix, stemmed, all
    /// terms required, and `limit` is 1 to 50 (default 20; applies to pages and tasks each).
    pub fn search(
        &self,
        workspace_id: &str,
        query: &str,
        limit: Option<u32>,
    ) -> Result<SearchResult, ApiError> {
        let mut path = format!(
            "/workspaces/{}/search?q={}",
            encode_component(workspace_id),
            encode_component(query)
        );
        if let Some(l) = limit {
            path.push_str(&format!("&limit={l}"));
        }
        self.call("GET", &path, None)
    }

    /// A page's comment threads with their comments, oldest thread first (GET /pages/:id/comments).
    pub fn page_comments(&self, page_id: &str) -> Result<Vec<CommentThread>, ApiError> {
        self.call(
            "GET",
            &format!("/pages/{}/comments", encode_component(page_id)),
            None,
        )
    }

    /// Start a thread (POST /pages/:id/comments; members and up). `thread_id` is a UUID the
    /// caller chose, the id of the `comment` mark; sending it again returns the same thread.
    pub fn add_comment_thread(
        &self,
        page_id: &str,
        thread_id: &str,
        quote: &str,
        body: &str,
    ) -> Result<CommentThread, ApiError> {
        self.call(
            "POST",
            &format!("/pages/{}/comments", encode_component(page_id)),
            Some(&json!({ "threadId": thread_id, "quote": quote, "body": body })),
        )
    }

    /// Reply to a thread (POST /comment-threads/:id/replies); this reopens a resolved thread.
    pub fn reply_to_thread(&self, thread_id: &str, body: &str) -> Result<CommentThread, ApiError> {
        self.call(
            "POST",
            &format!("/comment-threads/{}/replies", encode_component(thread_id)),
            Some(&json!({ "body": body })),
        )
    }

    /// Resolve or reopen a thread (PATCH /comment-threads/:id; members and up).
    pub fn set_thread_resolved(
        &self,
        thread_id: &str,
        resolved: bool,
    ) -> Result<CommentThread, ApiError> {
        self.call(
            "PATCH",
            &format!("/comment-threads/{}", encode_component(thread_id)),
            Some(&json!({ "resolved": resolved })),
        )
    }

    /// Delete a whole thread (DELETE /comment-threads/:id): its starter or a workspace admin.
    pub fn delete_comment_thread(&self, thread_id: &str) -> Result<(), ApiError> {
        let _: Value = self.call(
            "DELETE",
            &format!("/comment-threads/{}", encode_component(thread_id)),
            None,
        )?;
        Ok(())
    }

    /// Edit your own comment (PATCH /comments/:id); answers with its thread.
    pub fn edit_comment(&self, comment_id: &str, body: &str) -> Result<CommentThread, ApiError> {
        self.call(
            "PATCH",
            &format!("/comments/{}", encode_component(comment_id)),
            Some(&json!({ "body": body })),
        )
    }

    /// Delete one comment (DELETE /comments/:id): its author or an admin. Deleting a thread's
    /// last comment deletes the thread; answers whether that happened.
    pub fn delete_comment(&self, comment_id: &str) -> Result<bool, ApiError> {
        let v: Value = self.call(
            "DELETE",
            &format!("/comments/{}", encode_component(comment_id)),
            None,
        )?;
        Ok(v["threadDeleted"].as_bool().unwrap_or(false))
    }

    /// A page's stored document (a Yjs update), as the server last saved it.
    pub fn page_doc(&self, page_id: &str) -> Result<Vec<u8>, ApiError> {
        let v: Value = self.call(
            "GET",
            &format!("/pages/{}/doc", encode_component(page_id)),
            None,
        )?;
        let b64 = v["ydoc"]
            .as_str()
            .ok_or_else(|| ApiError::Decode("no ydoc".into()))?;
        base64::engine::general_purpose::STANDARD
            .decode(b64)
            .map_err(|e| ApiError::Decode(e.to_string()))
    }
}

/// A JSON body with an `error` string, as our server answers every refusal.
fn is_json_error(res: &Response) -> bool {
    serde_json::from_str::<Value>(&res.body)
        .map(|v| v["error"].is_string())
        .unwrap_or(false)
}

fn is_device_revoked(res: &Response) -> bool {
    serde_json::from_str::<Value>(&res.body)
        .map(|v| v["code"] == "device_revoked")
        .unwrap_or(false)
}

/// `encodeURIComponent`.
pub fn encode_component(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}
