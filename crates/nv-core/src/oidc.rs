//! "Sign in with <core>" for the apps (docs/design/core-auth-migration.md §6 on `feat/core-auth`).
//!
//! 1. `sign_in_options()`: show the button only when `core_name` is set (the server advertises the
//!    Universal Core and has a native client), and the password form unless `passwords` is false.
//! 2. `begin_core_sign_in(redirect_uri)`: open `authorize_url` with the system's sign-in browser:
//!    Apple `ASWebAuthenticationSession` (callback scheme `com.devswartz.notivelo`), Windows
//!    `WebAuthenticationBroker` or a loopback listener (`http://127.0.0.1:<port>/oauth/callback`, or
//!    `notivelo://oauth/callback`), Android Custom Tabs (`com.devswartz.notivelo:/oauth/callback`).
//! 3. `finish_core_sign_in(callback_url)`: hand back the URL the browser ended on. Answers `SignedIn`
//!    exactly like `sign_in`: keep `refresh_token` in the keychain as today (`restore_session` and
//!    refreshes know it is the core's).
//!
//! A cancelled sign-in is `CoreError::Server { status: 401, code: Some("access_denied") }`.

use crate::{Core, CoreError, SignedIn};

/// What the sign-in screen should offer.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct SignInOptions {
    /// "Sign in with <core_name>": shown only when set.
    pub core_name: Option<String>,
    /// The email + password form (false once the server has switched to the core only).
    pub passwords: bool,
    /// Whether "Create an account" may be offered.
    pub signup_open: bool,
}

/// Open `authorize_url` in the system's sign-in browser; `state` is for logs and checks only.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct CoreSignInStart {
    pub authorize_url: String,
    pub state: String,
}

#[uniffi::export]
impl Core {
    /// `GET /api/auth/config`, as the sign-in screen needs it. Online only.
    pub fn sign_in_options(&self) -> Result<SignInOptions, CoreError> {
        let c = self.api.auth_config()?;
        let core_name = c.native_oidc().map(|o| o.name.clone());
        Ok(SignInOptions {
            passwords: !(core_name.is_some() && c.local_passwords == Some(false)),
            core_name,
            signup_open: c.signup_open,
        })
    }

    /// Start "Sign in with <core>" (code + PKCE). A new call replaces an unfinished one.
    pub fn begin_core_sign_in(&self, redirect_uri: String) -> Result<CoreSignInStart, CoreError> {
        let s = self.api.oidc_begin(&redirect_uri)?;
        Ok(CoreSignInStart {
            authorize_url: s.authorize_url,
            state: s.state,
        })
    }

    /// Finish with the callback URL the system browser returned. Links (or creates) the account.
    pub fn finish_core_sign_in(&self, callback_url: String) -> Result<SignedIn, CoreError> {
        Ok(self.signed_in(self.api.oidc_complete(&callback_url)?))
    }
}
