//! Opt-in password logins. The local index contains display identities only.
//! A stored secret never crosses IPC, even when authentication fails.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use keyring_core::{CredentialStore, Entry, Error::NoEntry};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use super::cli::{self, P4Env};
use super::{normalize_charset, P4Auth};
use crate::error::{AppError, AppResult};
use crate::persistence::{data_file, write_json};

const UNAVAILABLE: &str = "Could not access the system credential store.";
static STORE: Mutex<()> = Mutex::new(());

fn uses_sso_helper() -> bool {
    std::env::var_os("P4LOGINSSO").is_some_and(|value| !value.is_empty())
}

fn system_entry(service: &str, key: &str) -> keyring_core::Result<Entry> {
    #[cfg(target_os = "macos")]
    let store: Arc<CredentialStore> = apple_native_keyring_store::keychain::Store::new()?;
    #[cfg(target_os = "linux")]
    let store: Arc<CredentialStore> =
        dbus_secret_service_keyring_store::Store::new_with_configuration(
            &[("connect-timeout", "5")].into(),
        )?;
    #[cfg(windows)]
    let store: Arc<CredentialStore> = windows_native_keyring_store::Store::new()?;
    // Windows defaults to enterprise roaming. Keep each opt-in local.
    #[cfg(windows)]
    let modifiers = [("persistence", "Local")].into();
    #[cfg(not(windows))]
    let modifiers = Default::default();
    Entry::new_in_store_with_modifiers(&store, service, key, &modifiers)
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct Account {
    port: String,
    user: String,
}

impl Account {
    fn eligible(&self) -> bool {
        let Some((protocol, address)) = self.port.split_once(':') else {
            return false;
        };
        matches!(protocol, "ssl" | "ssl4" | "ssl6" | "ssl46" | "ssl64")
            && address.rsplit_once(':').is_some_and(|(host, port)| {
                !host.is_empty()
                    && !host.contains(['/', '\\', '@'])
                    && port.bytes().all(|c| c.is_ascii_digit())
                    && port.parse::<u16>().is_ok_and(|port| port > 0)
            })
            && !self.user.is_empty()
            && !self
                .port
                .chars()
                .chain(self.user.chars())
                .any(|c| c.is_control() || c.is_whitespace())
    }

    fn key(&self) -> String {
        // Credential Manager compares target names case-insensitively.
        let mut hash = Sha256::new();
        hash.update(self.port.as_bytes());
        hash.update([0]);
        hash.update(self.user.as_bytes());
        format!("{:x}", hash.finalize())
    }
}

pub struct Logins {
    index: PathBuf,
    service: String,
}

impl Logins {
    pub fn new(app: &tauri::AppHandle) -> AppResult<Self> {
        Ok(Self {
            index: data_file(app, "p4-logins.json")?,
            service: format!("{}.perforce", app.config().identifier),
        })
    }

    fn entry(&self, account: &Account) -> AppResult<Entry> {
        system_entry(&self.service, &account.key()).map_err(|_| AppError::msg(UNAVAILABLE))
    }

    pub fn list(&self) -> AppResult<Vec<Account>> {
        match std::fs::read(&self.index) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| AppError::msg(UNAVAILABLE)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
            Err(error) => Err(error.into()),
        }
    }

    pub fn forget(&self, account: &Account) -> AppResult<()> {
        let _lock = STORE.lock().unwrap_or_else(|err| err.into_inner());
        let mut accounts = self.list()?;
        if !accounts.contains(account) {
            return Ok(());
        }
        self.remove(&mut accounts, account, &self.entry(account)?)
    }

    fn remove(
        &self,
        accounts: &mut Vec<Account>,
        account: &Account,
        entry: &Entry,
    ) -> AppResult<()> {
        match entry.delete_credential() {
            Ok(()) | Err(NoEntry) => (),
            Err(_) => return Err(AppError::msg(UNAVAILABLE)),
        }
        accounts.retain(|existing| existing != account);
        write_json(&self.index, accounts)
    }

    fn save(&self, account: Account, entry: &Entry, secret: &[u8]) -> AppResult<()> {
        let mut accounts = self.list()?;
        entry
            .set_secret(secret)
            .map_err(|_| AppError::msg(UNAVAILABLE))?;
        if !accounts.contains(&account) {
            accounts.push(account);
            if let Err(error) = write_json(&self.index, &accounts) {
                let _ = entry.delete_credential();
                return Err(error);
            }
        }
        Ok(())
    }

    fn environment(&self, account: &Account, charset: &str) -> AppResult<P4Env> {
        if !account.eligible() {
            return Err(AppError::msg(
                "Saved passwords require an SSL server and a user.",
            ));
        }
        Ok(P4Env {
            cwd: self.index.parent().unwrap().to_owned(),
            port: account.port.clone(),
            user: account.user.clone(),
            client: String::new(),
            charset: normalize_charset(charset),
        })
    }

    pub fn remember(&self, auth: P4Auth) -> AppResult<bool> {
        let password = Zeroizing::new(auth.password);
        if password.is_empty() || password.contains(['\n', '\r', '\0']) {
            return Err(AppError::msg("Enter a valid password."));
        }
        let account = Account {
            port: auth.port,
            user: auth.user,
        };
        let env = self.environment(&account, &auth.charset)?;
        if uses_sso_helper() {
            // A successful SSO login does not validate the entered password.
            return cli::login(&env, &password).map(|()| false);
        }
        let _lock = STORE.lock().unwrap_or_else(|err| err.into_inner());
        let program = cli::require_p4()?.canonicalize()?;
        self.login_and_save(
            &account,
            &program,
            &env,
            &password,
            self.entry(&account).as_ref().ok(),
        )
    }

    fn login_and_save(
        &self,
        account: &Account,
        program: &Path,
        env: &P4Env,
        password: &str,
        entry: Option<&Entry>,
    ) -> AppResult<bool> {
        let identity = executable_identity(program);
        cli::credential_command(program, env, Some(password))?;
        cli::credential_command(program, env, None)?;
        // A storage failure must not invalidate a successful login.
        let (Ok(identity), Some(entry)) = (identity, entry) else {
            return Ok(false);
        };
        let mut secret = Zeroizing::new(Vec::with_capacity(identity.len() + password.len()));
        secret.extend_from_slice(&identity);
        secret.extend_from_slice(password.as_bytes());
        Ok(self.save(account.clone(), entry, &secret).is_ok())
    }

    pub fn try_login(&self, account: Account, charset: &str) -> AppResult<bool> {
        if !account.eligible() {
            return Ok(false);
        }
        let _lock = STORE.lock().unwrap_or_else(|err| err.into_inner());
        let Ok(mut accounts) = self.list() else {
            return Ok(false);
        };
        if !accounts.contains(&account) || uses_sso_helper() {
            return Ok(false);
        }
        let program = cli::require_p4()?.canonicalize()?;
        let env = self.environment(&account, charset)?;
        let Ok(entry) = self.entry(&account) else {
            return Ok(false);
        };
        self.restore(&mut accounts, &account, &entry, &program, &env)
    }

    fn restore(
        &self,
        accounts: &mut Vec<Account>,
        account: &Account,
        entry: &Entry,
        program: &Path,
        env: &P4Env,
    ) -> AppResult<bool> {
        // A concurrent request may have already refreshed this ticket.
        match cli::credential_command(program, env, None) {
            Ok(()) => return Ok(true),
            Err(AppError::P4Login) => (),
            Err(error) => return Err(error),
        }
        let secret = match entry.get_secret() {
            Ok(bytes) => Zeroizing::new(bytes),
            Err(NoEntry) => {
                self.remove(accounts, account, entry)?;
                return Ok(false);
            }
            Err(_) => return Ok(false),
        };
        let identity = executable_identity(program)?;
        let Some(password) = secret
            .strip_prefix(&identity)
            .and_then(|bytes| std::str::from_utf8(bytes).ok())
        else {
            return Ok(false);
        };
        if password.is_empty() || password.contains(['\n', '\r', '\0']) {
            return Ok(false);
        }
        match cli::credential_command(program, env, Some(password)) {
            Ok(()) => Ok(cli::credential_command(program, env, None).is_ok()),
            Err(AppError::P4Login) => {
                // Never repeatedly submit a rejected password on later requests.
                self.remove(accounts, account, entry)?;
                Ok(false)
            }
            Err(error) => Err(error),
        }
    }
}

// The selected CLI can be replaced in Settings. Authorize the specific binary
// used for the interactive login, independently of mutable app preferences.
fn executable_identity(program: &Path) -> AppResult<[u8; 32]> {
    let mut hash = Sha256::new();
    hash.update(program.as_os_str().as_encoded_bytes());
    hash.update([0]);
    std::io::copy(&mut std::fs::File::open(program)?, &mut hash)?;
    Ok(hash.finalize().into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn account() -> Account {
        Account {
            port: "ssl:server.example.com:1666".into(),
            user: "alice".into(),
        }
    }

    fn fixture(root: &Path) -> (Logins, Entry) {
        let logins = Logins {
            index: root.join("accounts.json"),
            service: "test".into(),
        };
        let store: Arc<CredentialStore> = keyring_core::mock::Store::new().unwrap();
        let entry = Entry::new_in_store(&store, &logins.service, &account().key()).unwrap();
        (logins, entry)
    }

    #[test]
    fn credentials_are_scoped_to_explicit_ssl_endpoints_and_exact_users() {
        let original = account();
        assert!(original.eligible());
        for port in [
            "server.example.com:1666",
            "tcp:server:1666",
            "ssl::1666",
            "ssl:host:0",
            "ssl:host:99999",
            "ssl:host:1666\n",
        ] {
            assert!(!Account {
                port: port.into(),
                ..account()
            }
            .eligible());
        }
        for (port, user) in [
            ("ssl:server.example.com:1666", "Alice"),
            ("ssl:other.example.com:1666", "alice"),
            ("ssl:server.example.com:1667", "alice"),
        ] {
            let other = Account {
                port: port.into(),
                user: user.into(),
            };
            assert!(other.eligible());
            assert_ne!(original.key(), other.key());
        }
    }

    #[test]
    fn only_account_names_reach_disk_and_forgetting_deletes_the_secret() {
        let dir = tempfile::tempdir().unwrap();
        let (logins, entry) = fixture(dir.path());
        logins.save(account(), &entry, b"first").unwrap();
        logins.save(account(), &entry, b"second").unwrap();
        let metadata = fs::read_to_string(&logins.index).unwrap();
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&metadata).unwrap(),
            serde_json::json!([{"port": "ssl:server.example.com:1666", "user": "alice"}])
        );
        assert_eq!(entry.get_secret().unwrap(), b"second");
        logins
            .remove(&mut logins.list().unwrap(), &account(), &entry)
            .unwrap();
        assert!(matches!(entry.get_secret(), Err(NoEntry)));
        assert!(logins.list().unwrap().is_empty());
    }

    #[test]
    fn index_failure_rolls_back_a_new_credential() {
        let dir = tempfile::tempdir().unwrap();
        let (mut logins, entry) = fixture(dir.path());
        logins.index = dir.path().join("missing").join("logins.json");
        assert!(logins.save(account(), &entry, b"sample").is_err());
        assert!(matches!(entry.get_secret(), Err(NoEntry)));
    }

    #[cfg(unix)]
    #[test]
    fn uses_stdin_and_a_verified_ticket_and_stops_after_one_rejected_attempt() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let dir = tempfile::tempdir().unwrap();
        // The shell can resolve a symlink in the working directory passed to p4.
        let state = dir.path().join("state");
        let alias = dir.path().join("linked-state");
        fs::create_dir(&state).unwrap();
        symlink(&state, &alias).unwrap();
        let (logins, entry) = fixture(&alias);
        let who = account();
        let env = logins.environment(&who, "utf8").unwrap();
        let program = dir.path().join("p4");
        let script = r#"#!/bin/sh
test -z "$P4CONFIG$P4LOGINSSO$P4PASSWD" || exit 2
test "$1" = "-d" && test "$2" -ef . || exit 2
shift 2
case "$*" in
    "-p ssl:server.example.com:1666 -u alice -C utf8 -ztag login -s")
        if test -f untrusted; then echo 'Run p4 trust to verify authenticity of the server.' >&2; exit 1; fi
        if test -f ticket; then
            echo '... User alice'
            echo '... TicketExpiration 3600'
        else
            echo 'Your session has expired, please login again.' >&2
            exit 1
        fi ;;
    "-p ssl:server.example.com:1666 -u alice -C utf8 login")
        IFS= read -r line || exit 2
        echo login >> attempts
        if test "$line" != " sample " || test -f rejected; then
            echo 'Password invalid.' >&2
            exit 1
        fi
        test -f no_ticket || touch ticket ;;
    *) exit 2 ;;
esac
"#;
        fs::write(&program, script).unwrap();
        fs::set_permissions(&program, fs::Permissions::from_mode(0o700)).unwrap();
        let login = |password, store| logins.login_and_save(&who, &program, &env, password, store);
        let restore = || logins.restore(&mut logins.list().unwrap(), &who, &entry, &program, &env);
        let flag = |name: &str| state.join(name);
        let attempts = || {
            fs::read_to_string(flag("attempts"))
                .unwrap()
                .lines()
                .count()
        };

        assert!(login("invalid", Some(&entry)).is_err());
        fs::write(flag("no_ticket"), "").unwrap();
        assert!(login(" sample ", Some(&entry)).is_err());
        assert!(logins.list().unwrap().is_empty());
        fs::remove_file(flag("no_ticket")).unwrap();
        assert!(!login(" sample ", None).unwrap());
        assert!(logins.list().unwrap().is_empty());
        assert!(login(" sample ", Some(&entry)).unwrap());
        assert!(restore().unwrap());
        assert_eq!(attempts(), 4);
        fs::remove_file(flag("ticket")).unwrap();
        fs::write(flag("untrusted"), "").unwrap();
        assert!(restore().is_err());
        fs::remove_file(flag("untrusted")).unwrap();
        fs::write(&program, format!("{script}\n")).unwrap();
        assert!(!restore().unwrap());
        assert_eq!(attempts(), 4);
        fs::write(&program, script).unwrap();
        assert!(restore().unwrap());
        assert_eq!(attempts(), 5);
        fs::remove_file(flag("ticket")).unwrap();
        fs::write(flag("rejected"), "").unwrap();
        assert!(!restore().unwrap());
        assert!(logins.list().unwrap().is_empty());
        assert!(matches!(entry.get_secret(), Err(NoEntry)));
        assert_eq!(attempts(), 6);
    }
}
