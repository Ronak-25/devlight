//! Database passwords in the OS credential store (macOS Keychain, Windows Credential Manager,
//! Secret Service on Linux). One entry per saved connection.
use crate::error::{AppError, AppResult};

pub const SERVICE: &str = "com.devlite.editor";

pub trait SecretStore: Send + Sync {
    fn get(&self, account: &str) -> AppResult<Option<String>>;
    fn set(&self, account: &str, secret: &str) -> AppResult<()>;
    fn delete(&self, account: &str) -> AppResult<()>;
}

pub fn account(connection_id: i64) -> String {
    format!("db-connection-{connection_id}")
}

pub struct Keychain {
    service: String,
}

impl Keychain {
    pub fn new(service: &str) -> Self {
        Self {
            service: service.to_owned(),
        }
    }
}

fn err(e: keyring::Error) -> AppError {
    // The keyring error never contains the secret.
    AppError::Internal(format!("keychain: {e}"))
}

impl SecretStore for Keychain {
    fn get(&self, account: &str) -> AppResult<Option<String>> {
        match keyring::Entry::new(&self.service, account)
            .map_err(err)?
            .get_password()
        {
            Ok(p) => Ok(Some(p)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(err(e)),
        }
    }

    fn set(&self, account: &str, secret: &str) -> AppResult<()> {
        keyring::Entry::new(&self.service, account)
            .map_err(err)?
            .set_password(secret)
            .map_err(err)
    }

    fn delete(&self, account: &str) -> AppResult<()> {
        match keyring::Entry::new(&self.service, account)
            .map_err(err)?
            .delete_credential()
        {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(err(e)),
        }
    }
}
