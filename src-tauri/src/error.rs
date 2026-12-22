use serde::ser::{Serialize, SerializeStruct, Serializer};

pub type AppResult<T> = Result<T, AppError>;

/// Every error that can cross the IPC boundary. Serialised as `{ kind, message }`
/// (see `src/types/ipc.ts`). Messages must never contain environment variables or file contents.
#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("path is outside the open workspace")]
    PathOutsideWorkspace,
    #[error("invalid path: {0}")]
    InvalidPath(String),
    #[error("not found: {0}")]
    NotFound(String),
    #[error("database error: {0}")]
    Database(#[from] rusqlite::Error),
    #[error("no workspace is open")]
    NoWorkspace,
    #[error("the file changed on disk since it was opened")]
    Conflict,
    #[error("{0}")]
    Unsupported(String),
    #[error("already exists: {0}")]
    AlreadyExists(String),
    #[error("internal error: {0}")]
    Internal(String),
    /// A git command failed; the message is git's own (stderr), trimmed.
    #[error("{0}")]
    Git(String),
    /// A database driver or server error (Phase 8); the message is the server's own.
    #[error("{0}")]
    Db(String),
    /// An HTTP request from the API testing tool failed before a response arrived.
    #[error("{0}")]
    Http(String),
    /// A Claude AI request failed; the message says why in plain words.
    #[error("{0}")]
    Ai(String),
}

impl AppError {
    pub fn kind(&self) -> &'static str {
        match self {
            Self::Io(_) => "Io",
            Self::PathOutsideWorkspace => "PathOutsideWorkspace",
            Self::InvalidPath(_) => "InvalidPath",
            Self::NotFound(_) => "NotFound",
            Self::Database(_) => "Database",
            Self::NoWorkspace => "NoWorkspace",
            Self::Conflict => "Conflict",
            Self::Unsupported(_) => "Unsupported",
            Self::AlreadyExists(_) => "AlreadyExists",
            Self::Internal(_) => "Internal",
            Self::Git(_) => "Git",
            Self::Db(_) => "Db",
            Self::Http(_) => "Http",
            Self::Ai(_) => "Ai",
        }
    }

    pub fn internal(e: impl std::fmt::Display) -> Self {
        Self::Internal(e.to_string())
    }
}

impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut s = serializer.serialize_struct("AppError", 2)?;
        s.serialize_field("kind", self.kind())?;
        s.serialize_field("message", &self.to_string())?;
        s.end()
    }
}
