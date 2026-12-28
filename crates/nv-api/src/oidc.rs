//! Sign-in with the Universal Core: OIDC authorization code + PKCE as a public native client
//! (docs/design/core-auth-migration.md §6, on the server branch `feat/core-auth`).
//!
//! The server advertises the core in `GET /api/auth/config` (`oidc: { name, issuer, clientId, scopes }`);
//! without it the apps show only the password form, as today. The flow:
//!
//! 1. `oidc_begin(redirect_uri)`: discovery at the issuer, a fresh PKCE verifier (S256), `state` and
//!    `nonce`; answers the authorize URL. The app opens it in the system browser
//!    (ASWebAuthenticationSession, WebAuthenticationBroker or a loopback listener, Custom Tabs).
//! 2. `oidc_complete(callback_url)`: the app hands back the URL the browser was sent to. The state must
//!    match (single use), `iss` (when present) must be the issuer; the code is exchanged at the core's
//!    token endpoint (no secret), and the account is linked on our server (`POST /api/auth/oidc/link` with
//!    the access token and the ID token, which the server validates against the core's keys).
//! 3. From then on the core's access token (15 min) is the bearer for our API and sockets, and its
//!    refresh token (60 d sliding, 90 d absolute; `offline_access`) refreshes at the core.
//!
//! Tokens are stored like today: the app keeps `Client::session_refresh_token()` in the keychain. For a
//! core sign-in that string is `oidc1.<core refresh token>`, so `restore` and refreshes know where to go
//! and no app storage changes.
//!
//! **No build knows the core's domain.** The issuer, this platform's client id and the audience come from
//! our server every time (`/api/auth/config`, the same data as `/.well-known/notivelo-auth`), then OIDC
//! discovery runs against that issuer. A build made before the production domain exists keeps working
//! after the swap. Only the redirect URIs are fixed per app.
//!
//! **Refresh discipline** (the core revokes the whole grant when a refresh token is presented twice, and
//! has no grace: docs/design/core-contract-review.md R1): one refresh at a time (`Client::refreshing`); the
//! new refresh token is adopted and handed to `on_rotated` (secure storage) before anything else, even
//! before `GET /me`; a refresh is sent once, never retried automatically; none is sent while the device
//! says it is offline; the core gets 30 s to answer; core access tokens are refreshed 2 minutes early.

use std::collections::HashMap;
use std::time::Duration;

use ring::digest;
use ring::rand::{SecureRandom, SystemRandom};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{encode_component, ApiError, AuthSession, Client, Request, Response, User};

/// Marks a stored refresh token as the core's (see the module docs).
pub const OIDC_PREFIX: &str = "oidc1.";

/// The user scope for membership writes at the core's `/v1` (contract v0.5 §1, §15.3).
pub const CORE_MANAGE_SCOPE: &str = "core:orgs.manage";

/// What the server says about signing in (`GET /api/auth/config`).
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthConfig {
    #[serde(default)]
    pub signup_open: bool,
    /// The Universal Core, when the server offers it.
    #[serde(default)]
    pub oidc: Option<OidcInfo>,
    /// False when passwords are off (AUTH_MODE=oidc); absent from servers without the core.
    #[serde(default)]
    pub local_passwords: Option<bool>,
    /// Who changes workspace memberships (invites, roles, removals, leaving, renames): `core` when
    /// the identity core is the authority and the apps write to it directly (ADR-081,
    /// `core_orgs.rs`); `local` or absent (every server before core-org-authority N3): the
    /// server's own routes, as before.
    #[serde(default)]
    pub membership_authority: Option<String>,
    /// Sign-up at the core when passwords are off: `open` or `invite` (`CORE_SIGNUP`). Absent
    /// from servers that keep passwords, and from older ones.
    #[serde(default)]
    pub signup: Option<String>,
    /// True when "Create account" can open the core's sign-up page directly: sign-up is open and
    /// the core lists `prompt=create`. Absent (false) on older servers.
    #[serde(default)]
    pub signup_direct: bool,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OidcInfo {
    /// For the button: "Sign in with <name>".
    pub name: String,
    pub issuer: String,
    /// The native apps' public client id (none: the server isn't set up for native sign-in).
    #[serde(default)]
    pub client_id: Option<String>,
    /// Per platform (`windows`, `apple`, `android`): where "Sign in with …" is rolled out, and the
    /// client id there. Absent on older servers (then `client_id` applies everywhere).
    #[serde(default)]
    pub clients: Option<HashMap<String, String>>,
    #[serde(default = "default_scopes")]
    pub scopes: String,
    /// The API's absolute URI, sent as RFC 8707 `resource` (the access token's `aud`).
    #[serde(default)]
    pub audience: Option<String>,
    /// The identity core's `/v1` resource (`https://<core host>/v1`, no trailing slash), when the
    /// native client may manage memberships there (ADR-081). Sign-in then names it as a second
    /// `resource` with scope `core:orgs.manage`, and `core_orgs.rs` refreshes to it.
    #[serde(default)]
    pub core_api: Option<String>,
}

/// This build's platform, as the server names it in `oidc.clients`.
pub fn native_platform() -> &'static str {
    if cfg!(any(target_os = "ios", target_os = "macos")) {
        "apple"
    } else if cfg!(target_os = "android") {
        "android"
    } else {
        "windows"
    }
}

impl OidcInfo {
    /// The client id for this platform; none while sign-in with the core isn't rolled out here.
    pub fn platform_client_id(&self) -> Option<String> {
        match &self.clients {
            Some(map) => map.get(native_platform()).cloned(),
            None => self.client_id.clone(),
        }
    }
}

fn default_scopes() -> String {
    "openid email profile offline_access".into()
}

impl AuthConfig {
    /// Whether the app should show "Sign in with …".
    pub fn native_oidc(&self) -> Option<&OidcInfo> {
        self.oidc
            .as_ref()
            .filter(|o| o.platform_client_id().is_some())
    }
}

/// Step 1's answer: open `authorize_url` in the system browser.
#[derive(Debug, Clone, PartialEq)]
pub struct OidcStart {
    pub authorize_url: String,
    pub state: String,
}

#[derive(Debug, Clone, Deserialize)]
struct Discovery {
    issuer: String,
    authorization_endpoint: String,
    token_endpoint: String,
    #[serde(default)]
    revocation_endpoint: Option<String>,
    /// "Initiating User Registration via OpenID Connect 1.0": `create` is listed when the core
    /// opens on its sign-up page for `prompt=create`.
    #[serde(default)]
    prompt_values_supported: Vec<String>,
}

/// Where the core is, once known (sign-in, or the first refresh after a restore).
#[derive(Debug, Clone)]
pub(crate) struct Endpoints {
    issuer: String,
    pub(crate) client_id: String,
    pub(crate) token_endpoint: String,
    revocation_endpoint: Option<String>,
    /// RFC 8707 `resource` (our API's absolute URI), when the server names one.
    resource: Option<String>,
    /// The core's `/v1` resource for membership writes (`OidcInfo::core_api`).
    pub(crate) core_api: Option<String>,
}

#[derive(Debug, Clone)]
struct Pending {
    state: String,
    verifier: String,
    redirect_uri: String,
    endpoints: Endpoints,
    /// The request carried `prompt=create`.
    create: bool,
}

#[derive(Default)]
pub(crate) struct OidcState {
    pending: std::sync::Mutex<Option<Pending>>,
    /// The core refused `prompt=create` (`invalid_request`) in this run: not sent again.
    create_refused: std::sync::atomic::AtomicBool,
    endpoints: std::sync::Mutex<Option<Endpoints>>,
    /// Membership writes at the core (`core_orgs.rs`): the `/v1` token and retry keys.
    pub(crate) orgs: crate::core_orgs::CoreOrgsState,
}

#[derive(Deserialize)]
pub(crate) struct TokenSet {
    pub(crate) access_token: String,
    #[serde(default)]
    pub(crate) expires_in: Option<u64>,
    #[serde(default)]
    pub(crate) refresh_token: Option<String>,
    #[serde(default)]
    id_token: Option<String>,
}

const CORE_TIMEOUT: Duration = Duration::from_secs(15);

fn random_b64(bytes: usize) -> Result<String, ApiError> {
    let mut buf = vec![0u8; bytes];
    SystemRandom::new()
        .fill(&mut buf)
        .map_err(|_| ApiError::Decode("no randomness".into()))?;
    Ok(b64url(&buf))
}

fn b64url(b: &[u8]) -> String {
    use base64::Engine;
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(b)
}

/// RFC 7636 S256: BASE64URL(SHA256(verifier)).
pub fn pkce_challenge(verifier: &str) -> String {
    b64url(digest::digest(&digest::SHA256, verifier.as_bytes()).as_ref())
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = (b[i] == b'%' && i + 2 < b.len())
            .then(|| {
                std::str::from_utf8(&b[i + 1..i + 3])
                    .ok()
                    .and_then(|h| u8::from_str_radix(h, 16).ok())
            })
            .flatten();
        match (b[i], hex) {
            (b'%', Some(v)) => {
                out.push(v);
                i += 3;
            }
            (b'+', _) => {
                out.push(b' ');
                i += 1;
            }
            (c, _) => {
                out.push(c);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// The query parameters of a callback URL (first value of each).
pub fn callback_params(url: &str) -> HashMap<String, String> {
    let q = url.split_once('?').map(|(_, q)| q).unwrap_or("");
    let q = q.split('#').next().unwrap_or("");
    let mut m = HashMap::new();
    for pair in q.split('&').filter(|p| !p.is_empty()) {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        m.entry(percent_decode(k))
            .or_insert_with(|| percent_decode(v));
    }
    m
}

pub(crate) fn form(pairs: &[(&str, &str)]) -> String {
    pairs
        .iter()
        .map(|(k, v)| format!("{}={}", encode_component(k), encode_component(v)))
        .collect::<Vec<_>>()
        .join("&")
}

pub(crate) fn http_error(status: u16, message: &str, code: Option<&str>) -> ApiError {
    ApiError::Http {
        status,
        message: message.to_string(),
        code: code.map(String::from),
        request_id: None,
    }
}

impl Client {
    /// `GET /api/auth/config`: whether to show "Sign in with …" (and the password form).
    pub fn auth_config(&self) -> Result<AuthConfig, ApiError> {
        Self::decode(self.send("GET", "/auth/config", None, None)?)
    }

    fn core_get(&self, url: &str) -> Result<Response, ApiError> {
        let req = Request {
            method: "GET",
            url: url.to_string(),
            bearer: None,
            body: None,
        };
        self.transport
            .send_within(&req, Some(CORE_TIMEOUT))
            .map_err(ApiError::Network)
    }

    pub(crate) fn core_form(&self, url: &str, body: &str) -> Result<Response, ApiError> {
        self.transport
            .send_form(url, body)
            .map_err(ApiError::Network)
    }

    fn discover(&self, info: &OidcInfo) -> Result<Endpoints, ApiError> {
        let client_id = info.platform_client_id().ok_or_else(|| {
            http_error(
                404,
                "This server doesn't offer organisation sign-in in the apps",
                Some("oidc_unavailable"),
            )
        })?;
        let url = format!(
            "{}/.well-known/openid-configuration",
            info.issuer.trim_end_matches('/')
        );
        let d: Discovery = Self::decode(self.core_get(&url)?)?;
        if d.issuer != info.issuer {
            return Err(ApiError::Decode(
                "the sign-in provider's issuer doesn't match".into(),
            ));
        }
        Ok(Endpoints {
            issuer: d.issuer,
            client_id,
            token_endpoint: d.token_endpoint,
            revocation_endpoint: d.revocation_endpoint,
            resource: info.audience.clone(),
            core_api: info.core_api.clone(),
        })
    }

    /// Step 1: the URL to open in the system browser. `redirect_uri` is the app's registered one
    /// (`com.devswartz.notivelo:/oauth/callback`, `notivelo://oauth/callback` or
    /// `http://127.0.0.1:<port>/oauth/callback`). A new call replaces an unfinished sign-in.
    pub fn oidc_begin(&self, redirect_uri: &str) -> Result<OidcStart, ApiError> {
        self.oidc_begin_with(redirect_uri, false)
    }

    /// Step 1 for "Create account": like `oidc_begin`, and the core opens on its sign-up page
    /// (`prompt=create`) when its discovery document lists that and sign-up isn't by invitation
    /// only. Otherwise the URL is the same as for signing in.
    pub fn oidc_begin_signup(&self, redirect_uri: &str) -> Result<OidcStart, ApiError> {
        self.oidc_begin_with(redirect_uri, true)
    }

    /// The core refused `prompt=create` in this run (`oidc_complete`): sign-up goes through the
    /// core's sign-in page from now on.
    pub fn oidc_create_refused(&self) -> bool {
        self.oidc
            .create_refused
            .load(std::sync::atomic::Ordering::Relaxed)
    }

    fn oidc_begin_with(&self, redirect_uri: &str, signup: bool) -> Result<OidcStart, ApiError> {
        let cfg = self.auth_config()?;
        let info = cfg.native_oidc().cloned().ok_or_else(|| {
            http_error(
                404,
                "This server doesn't offer organisation sign-in",
                Some("oidc_unavailable"),
            )
        })?;
        let url = format!(
            "{}/.well-known/openid-configuration",
            info.issuer.trim_end_matches('/')
        );
        let d: Discovery = Self::decode(self.core_get(&url)?)?;
        if d.issuer != info.issuer {
            return Err(ApiError::Decode(
                "the sign-in provider's issuer doesn't match".into(),
            ));
        }
        let endpoints = Endpoints {
            issuer: d.issuer.clone(),
            client_id: info.platform_client_id().unwrap_or_default(),
            token_endpoint: d.token_endpoint.clone(),
            revocation_endpoint: d.revocation_endpoint.clone(),
            resource: info.audience.clone(),
            core_api: info.core_api.clone(),
        };
        let verifier = random_b64(48)?;
        let state = random_b64(24)?;
        let nonce = random_b64(24)?;
        // Membership management at the core (ADR-081): the grant also names the core's `/v1` and
        // `core:orgs.manage`; the code is still exchanged for our API only, and `core_orgs.rs`
        // refreshes to `/v1` when a member is invited, removed or changed.
        let core_api = endpoints
            .core_api
            .clone()
            .filter(|_| endpoints.resource.is_some());
        let mut scopes = info.scopes.clone();
        if core_api.is_some() && !scopes.split_whitespace().any(|s| s == CORE_MANAGE_SCOPE) {
            scopes = format!("{scopes} {CORE_MANAGE_SCOPE}");
        }
        let mut params = vec![
            ("response_type", "code".to_string()),
            ("client_id", endpoints.client_id.clone()),
            ("redirect_uri", redirect_uri.to_string()),
            ("scope", scopes),
            ("state", state.clone()),
            ("nonce", nonce),
            ("code_challenge", pkce_challenge(&verifier)),
            ("code_challenge_method", "S256".to_string()),
        ];
        if let Some(r) = &endpoints.resource {
            params.push(("resource", r.clone()));
        }
        if let Some(c) = core_api {
            params.push(("resource", c));
        }
        // The core issues refresh tokens (offline_access) only with explicit consent.
        let consent = info
            .scopes
            .split_whitespace()
            .any(|s| s == "offline_access");
        // The server decides (`signupDirect`: its sign-up is open, the core lists the value and
        // CORE_PROMPT_CREATE isn't off); discovery alone never does (a core lists it even while
        // its sign-up is closed). Never sent to a core that doesn't list it (an unknown prompt
        // value is an error there), nor again after the core refused it.
        let create = signup
            && cfg.signup.as_deref() == Some("open")
            && cfg.signup_direct
            && !self.oidc_create_refused()
            && d.prompt_values_supported.iter().any(|p| p == "create");
        match (create, consent) {
            (true, true) => params.push(("prompt", "create consent".to_string())),
            (true, false) => params.push(("prompt", "create".to_string())),
            (false, true) => params.push(("prompt", "consent".to_string())),
            (false, false) => {}
        }
        let query = params
            .iter()
            .map(|(k, v)| format!("{k}={}", encode_component(v)))
            .collect::<Vec<_>>()
            .join("&");
        let sep = if d.authorization_endpoint.contains('?') {
            '&'
        } else {
            '?'
        };
        *self.oidc.pending.lock().unwrap() = Some(Pending {
            state: state.clone(),
            verifier,
            redirect_uri: redirect_uri.to_string(),
            endpoints,
            create,
        });
        Ok(OidcStart {
            authorize_url: format!("{}{sep}{query}", d.authorization_endpoint),
            state,
        })
    }

    /// Step 2: finish with the URL the browser came back to. Signs in (and links or creates the
    /// account on our server). The pending sign-in is used up whatever happens.
    pub fn oidc_complete(&self, callback_url: &str) -> Result<AuthSession, ApiError> {
        let p = callback_params(callback_url);
        let pending = self.oidc.pending.lock().unwrap().take().ok_or_else(|| {
            http_error(
                400,
                "No sign-in is in progress. Start again.",
                Some("oidc_no_pending"),
            )
        })?;
        if p.get("state") != Some(&pending.state) {
            return Err(http_error(
                400,
                "That sign-in didn't come from this app. Start again.",
                Some("oidc_state"),
            ));
        }
        let iss_ok = p
            .get("iss")
            .map_or(true, |iss| iss == &pending.endpoints.issuer);
        if let Some(e) = p.get("error") {
            // A core that lists `prompt=create` but refuses it (rolled back) answers
            // invalid_request. Matched on our own record that this request carried `create`
            // (state checked above), not on the description. The app starts again once
            // (`oidc_create_refused`); that request carries no `create`, so it can't repeat.
            if e == "invalid_request" && pending.create && iss_ok {
                self.oidc
                    .create_refused
                    .store(true, std::sync::atomic::Ordering::Relaxed);
                return Err(http_error(
                    401,
                    "The sign-up page didn't open. Try again and choose “Create an account” on the next page.",
                    Some("oidc_create_refused"),
                ));
            }
            let msg = if e == "access_denied" {
                "Sign-in was cancelled."
            } else {
                "Sign-in didn't work. Try again."
            };
            return Err(http_error(401, msg, Some(e)));
        }
        if let Some(iss) = p.get("iss") {
            if iss != &pending.endpoints.issuer {
                return Err(http_error(
                    400,
                    "The sign-in answer came from the wrong provider.",
                    Some("oidc_issuer"),
                ));
            }
        }
        let code = p.get("code").ok_or_else(|| {
            http_error(400, "The sign-in answer had no code.", Some("oidc_no_code"))
        })?;
        let mut pairs = vec![
            ("grant_type", "authorization_code"),
            ("code", code.as_str()),
            ("redirect_uri", pending.redirect_uri.as_str()),
            ("client_id", pending.endpoints.client_id.as_str()),
            ("code_verifier", pending.verifier.as_str()),
        ];
        if let Some(r) = &pending.endpoints.resource {
            pairs.push(("resource", r.as_str()));
        }
        let res = self.core_form(&pending.endpoints.token_endpoint, &form(&pairs))?;
        let t = Self::token_answer(res)?;
        let id_token = t
            .id_token
            .clone()
            .ok_or_else(|| ApiError::Decode("the sign-in provider sent no ID token".into()))?;
        // Link (or create) the account on our server; it checks the ID token against the core's keys.
        let linked: Value = Self::decode(self.send(
            "POST",
            "/auth/oidc/link",
            Some(t.access_token.clone()),
            Some(&json!({ "idToken": id_token })),
        )?)?;
        let user: User = serde_json::from_value(linked["user"].clone())
            .map_err(|e| ApiError::Decode(e.to_string()))?;
        let refresh = t.refresh_token.clone().ok_or_else(|| {
            ApiError::Decode("the sign-in provider sent no refresh token (offline_access)".into())
        })?;
        *self.oidc.endpoints.lock().unwrap() = Some(pending.endpoints);
        self.forget_core_token();
        let s = AuthSession {
            access_token: t.access_token,
            expires_in: t.expires_in.unwrap_or(900),
            refresh_token: format!("{OIDC_PREFIX}{refresh}"),
            user,
        };
        self.adopt(&s);
        Ok(s)
    }

    pub(crate) fn token_answer(res: Response) -> Result<TokenSet, ApiError> {
        if !(200..300).contains(&res.status) {
            let data: Value = serde_json::from_str(&res.body).unwrap_or(Value::Null);
            return Err(http_error(
                res.status,
                data["error_description"]
                    .as_str()
                    .unwrap_or("The sign-in provider refused the request"),
                data["error"].as_str(),
            ));
        }
        serde_json::from_str(&res.body).map_err(|e| ApiError::Decode(e.to_string()))
    }

    /// The core's endpoints: as of the sign-in, or found again (after a restore) through our server.
    pub(crate) fn core_endpoints(&self) -> Result<Endpoints, ApiError> {
        if let Some(e) = self.oidc.endpoints.lock().unwrap().clone() {
            return Ok(e);
        }
        let cfg = self.auth_config()?;
        // A server that stopped advertising the core still honours existing sign-ins; the issuer
        // is needed to refresh, so without it the session can't continue.
        let info = cfg.native_oidc().cloned().ok_or(ApiError::SignedOut)?;
        let e = self.discover(&info)?;
        *self.oidc.endpoints.lock().unwrap() = Some(e.clone());
        Ok(e)
    }

    /// A refresh of a core session (`stored` is `oidc1.<token>`), with `refreshing` held (single
    /// flight). See the module docs, "Refresh discipline".
    pub(crate) fn oidc_refresh_locked(&self, stored: &str) -> Result<AuthSession, ApiError> {
        // Offline: don't spend the refresh token on a request whose answer would likely be lost.
        if !self.is_reachable() {
            return Err(ApiError::Network(
                "offline: the sign-in refreshes when the network is back".into(),
            ));
        }
        let rt = &stored[OIDC_PREFIX.len()..];
        let e = self.core_endpoints()?;
        let mut pairs = vec![
            ("grant_type", "refresh_token"),
            ("refresh_token", rt),
            ("client_id", e.client_id.as_str()),
        ];
        if let Some(r) = &e.resource {
            pairs.push(("resource", r.as_str()));
        }
        // Sent once. A network error leaves the stored token as it was; nothing retries it here.
        let res = self.core_form(&e.token_endpoint, &form(&pairs))?;
        if res.status == 400 || res.status == 401 {
            let data: Value = serde_json::from_str(&res.body).unwrap_or(Value::Null);
            let err = data["error"].as_str().unwrap_or("");
            if res.status == 401 || err == "invalid_grant" || err == "invalid_client" {
                // Revoked, expired (60 d idle / 90 d absolute), replayed, or a different core now
                // (the domain was swapped): signed out. Discovery is redone at the next sign-in.
                self.forget_if_current(stored);
                *self.oidc.endpoints.lock().unwrap() = None;
                return Err(ApiError::SignedOut);
            }
            // Anything else (a misconfigured request) keeps the session: it may work after a fix.
            return Err(http_error(
                res.status,
                data["error_description"]
                    .as_str()
                    .unwrap_or("The sign-in provider refused the request"),
                Some(err).filter(|e| !e.is_empty()),
            ));
        }
        let t = Self::token_answer(res)?;
        let refresh = format!("{OIDC_PREFIX}{}", t.refresh_token.as_deref().unwrap_or(rt));
        // Persist before use: the rotated token goes to memory and to secure storage (`on_rotated`)
        // now, before `GET /me` or anything else that could fail and lose it.
        self.adopt_tokens(&t.access_token, t.expires_in.unwrap_or(900), &refresh);
        let user = match self.user() {
            Some(u) => u,
            None => Self::decode(self.send("GET", "/me", Some(t.access_token.clone()), None)?)?,
        };
        let s = AuthSession {
            access_token: t.access_token,
            expires_in: t.expires_in.unwrap_or(900),
            refresh_token: refresh,
            user,
        };
        self.adopt(&s); // the user; the refresh token is the same, so `on_rotated` doesn't fire again
        Ok(s)
    }

    /// Sign-out of a core session: revoke its refresh token at the core (best effort).
    pub(crate) fn oidc_logout(&self, stored: &str) {
        let rt = &stored[OIDC_PREFIX.len()..];
        if let Ok(e) = self.core_endpoints() {
            if let Some(url) = &e.revocation_endpoint {
                let _ = self.core_form(
                    url,
                    &form(&[
                        ("token", rt),
                        ("token_type_hint", "refresh_token"),
                        ("client_id", &e.client_id),
                    ]),
                );
            }
        }
        *self.oidc.endpoints.lock().unwrap() = None;
        self.forget_core_token();
    }
}
