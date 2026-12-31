use axum::{
    Json,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    io,
    time::{SystemTime, UNIX_EPOCH},
};

pub const VERSION: u8 = 1;
pub const HOUR: u64 = 3_600_000;
pub const DAY: u64 = 24 * HOUR;

pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("clock before epoch")
        .as_millis() as u64
}
pub fn identifier(s: &str, max: usize) -> bool {
    !s.is_empty()
        && s.len() <= max
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}
pub fn digest(value: &impl Serialize) -> String {
    format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(value).expect("typed JSON"))
    )
}
pub fn challenge() -> io::Result<String> {
    use std::io::Read;
    let mut bytes = [0u8; 32];
    std::fs::File::open("/dev/urandom")?.read_exact(&mut bytes)?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
}
#[derive(Debug)]
pub struct Error(pub StatusCode, pub &'static str);
pub const INVALID: Error = Error(StatusCode::BAD_REQUEST, "invalid_request");
pub const CONFLICT: Error = Error(StatusCode::CONFLICT, "job_conflict");
pub const NOT_FOUND: Error = Error(StatusCode::NOT_FOUND, "not_found");
pub const BUSY: Error = Error(StatusCode::TOO_MANY_REQUESTS, "busy");
pub type Api<T> = Result<T, Error>;
impl From<io::Error> for Error {
    fn from(_: io::Error) -> Self {
        Self(StatusCode::SERVICE_UNAVAILABLE, "storage_unavailable")
    }
}
impl IntoResponse for Error {
    fn into_response(self) -> Response {
        (self.0, Json(serde_json::json!({"error":self.1}))).into_response()
    }
}
#[derive(Deserialize, Serialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct Part {
    pub id: String,
    pub path: String,
    pub size: u64,
    pub sha256: String,
}
#[derive(Deserialize, Serialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct Output {
    pub id: String,
    pub path: String,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Create {
    pub version: u8,
    pub job_id: String,
    pub generation: u64,
    pub instructions: String,
    pub expires_at_ms: u64,
    pub timeout_ms: u64,
    #[serde(default = "day")]
    pub retention_ms: u64,
    #[serde(default)]
    pub inputs: Vec<Part>,
    #[serde(default)]
    pub outputs: Vec<Output>,
}
fn day() -> u64 {
    DAY
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Launch {
    pub version: u8,
    pub job_id: String,
    pub generation: u64,
    pub digest: String,
    pub challenge: String,
    pub expires_at_ms: u64,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Withdraw {
    pub version: u8,
    pub job_id: String,
    pub generation: u64,
    pub digest: String,
    pub expires_at_ms: u64,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Ack {
    pub version: u8,
    pub job_id: String,
    pub revision: u64,
    pub result_digest: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Reconcile {
    pub version: u8,
    pub job_id: String,
    pub generation: u64,
    pub digest: String,
    pub revision: u64,
    pub status: Status,
    pub result_digest: String,
}
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "lowercase")]
pub enum Operation {
    Create(Create),
    Withdraw(Withdraw),
    Launch(Launch),
    Ack(Ack),
    Reconcile(Reconcile),
}
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Staged,
    Running,
    Stopping,
    Completed,
    Partial,
    Failed,
    Uncertain,
    Cancelled,
    Expired,
}
#[derive(Serialize, Deserialize)]
pub struct Answer {
    pub text: String,
    pub outputs: Vec<Part>,
}
#[derive(Serialize, Deserialize, Clone, Copy)]
pub struct Usage {
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cache_read_tokens: Option<u64>,
    pub thinking_tokens: Option<u64>,
    pub total_tokens: Option<u64>,
}
#[derive(Serialize, Deserialize)]
pub struct Record {
    pub version: u8,
    pub job_id: String,
    pub generation: u64,
    pub digest: String,
    pub revision: u64,
    pub status: Status,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
    pub expires_at_ms: u64,
    pub retention_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub challenge: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub result: Option<Answer>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub result_digest: Option<String>,
    #[serde(default)]
    pub acknowledged: bool,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub usage: Option<Usage>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub reconciled: bool,
}
impl Record {
    pub fn staged(create: &Create) -> io::Result<Self> {
        let t = now();
        Ok(Self {
            version: VERSION,
            job_id: create.job_id.clone(),
            generation: create.generation,
            digest: digest(create),
            revision: 1,
            status: Status::Staged,
            created_at_ms: t,
            updated_at_ms: t,
            expires_at_ms: create.expires_at_ms,
            retention_ms: create.retention_ms,
            challenge: Some(challenge()?),
            code: None,
            result: None,
            result_digest: None,
            acknowledged: false,
            usage: None,
            reconciled: false,
        })
    }
    pub fn advance(&mut self, status: Status, code: Option<&str>) {
        self.status = status;
        self.code = code.map(Into::into);
        self.updated_at_ms = now();
        self.revision += 1;
        self.challenge = None;
    }
}
