//! Secrets (the refresh token) in the OS keychain: macOS Keychain, Windows
//! Credential Manager. Entries are namespaced by server URL, so switching
//! servers never sends one server's token to another.

use keyring::Entry;
#[cfg(target_os = "linux")]
use std::{collections::HashMap, sync::Mutex};

const SERVICE: &str = "com.devswartz.notivelo";

fn entry(server: &str, key: &str) -> Result<Entry, String> {
    let account = if server.is_empty() { key.to_string() } else { format!("{key}@{server}") };
    Entry::new(SERVICE, &account).map_err(|e| e.to_string())
}

/// Linux only: where a value goes when no Secret Service is running (a bare window manager, a
/// container). Sign-in then still works for this run; nothing is written to disk.
#[cfg(target_os = "linux")]
static MEMORY: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);

#[cfg(target_os = "linux")]
fn memory<T>(f: impl FnOnce(&mut HashMap<String, String>) -> T) -> T {
    let mut g = MEMORY.lock().unwrap_or_else(|e| e.into_inner());
    f(g.get_or_insert_with(HashMap::new))
}

#[cfg(target_os = "linux")]
fn mem_key(server: &str, key: &str) -> String {
    format!("{key}@{server}")
}

#[cfg(target_os = "linux")]
pub fn get(server: &str, key: &str) -> Result<Option<String>, String> {
    match entry(server, key).map(|e| e.get_password()) {
        Ok(Ok(v)) => Ok(Some(v)),
        Ok(Err(keyring::Error::NoEntry)) => Ok(memory(|m| m.get(&mem_key(server, key)).cloned())),
        _ => Ok(memory(|m| m.get(&mem_key(server, key)).cloned())),
    }
}

#[cfg(target_os = "linux")]
pub fn set(server: &str, key: &str, value: &str) -> Result<(), String> {
    match entry(server, key).map(|e| e.set_password(value)) {
        Ok(Ok(())) => {
            memory(|m| m.remove(&mem_key(server, key)));
        }
        other => {
            if let Ok(Err(e)) = other {
                eprintln!("keychain unavailable ({e}); keeping the sign-in in memory for this run");
            }
            memory(|m| m.insert(mem_key(server, key), value.to_string()));
        }
    }
    Ok(())
}

#[cfg(target_os = "linux")]
pub fn remove(server: &str, key: &str) -> Result<(), String> {
    memory(|m| m.remove(&mem_key(server, key)));
    // A missing or unreachable keychain is fine: there is nothing to remove.
    let _ = entry(server, key).map(|e| e.delete_credential());
    Ok(())
}

#[cfg(not(target_os = "linux"))]
pub fn get(server: &str, key: &str) -> Result<Option<String>, String> {
    match entry(server, key)?.get_password() {
        Ok(v) => Ok(Some(v)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

#[cfg(not(target_os = "linux"))]
pub fn set(server: &str, key: &str, value: &str) -> Result<(), String> {
    entry(server, key)?.set_password(value).map_err(|e| e.to_string())
}

#[cfg(not(target_os = "linux"))]
pub fn remove(server: &str, key: &str) -> Result<(), String> {
    match entry(server, key)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}
