use crate::{files, jobs::Service, wire::*};
use axum::{
    Json, Router,
    body::{Body, to_bytes},
    extract::{ConnectInfo, DefaultBodyLimit, FromRequest, Multipart, Path, Query, Request, State},
    http::{StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use std::{net::SocketAddr, time::Duration};
use subtle::ConstantTimeEq;
use tokio_util::io::ReaderStream;

pub fn router(service: Service) -> Router {
    Router::new()
        .route("/jobs", post(submit))
        .route("/jobs/{id}", get(lookup))
        .route("/jobs/{id}/cancel", post(cancel))
        .layer(DefaultBodyLimit::max(files::MAX_UPLOAD + 2 * 1024 * 1024))
        .layer(middleware::from_fn_with_state(service.clone(), authorize))
        .with_state(service)
}

async fn authorize(
    State(s): State<Service>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    req: Request,
    next: Next,
) -> Response {
    let mut auth = req.headers().get_all(header::AUTHORIZATION).iter();
    let authorized = auth
        .next()
        .and_then(|v| v.as_bytes().strip_prefix(b"Bearer "))
        .is_some_and(|token| bool::from(token.ct_eq(s.config.token.as_bytes())));
    if peer.ip() != s.config.peer
        || !authorized
        || auth.next().is_some()
        || req.headers().contains_key(header::ORIGIN)
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    let mut response = next.run(req).await;
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    response
}

const MANIFEST: usize = 256 * 1024;
async fn parse(req: Request) -> Api<(Operation, Option<Multipart>)> {
    let kind = req
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(';').next())
        .ok_or(INVALID)?;
    match kind {
        "application/json" => {
            let body = to_bytes(req.into_body(), MANIFEST)
                .await
                .map_err(|_| INVALID)?;
            Ok((serde_json::from_slice(&body).map_err(|_| INVALID)?, None))
        }
        "multipart/form-data" => {
            let mut multipart = Multipart::from_request(req, &())
                .await
                .map_err(|_| INVALID)?;
            let mut field = multipart
                .next_field()
                .await
                .map_err(|_| INVALID)?
                .ok_or(INVALID)?;
            if field.name() != Some("manifest") {
                return Err(INVALID);
            }
            let mut raw = Vec::new();
            while let Some(bytes) = field.chunk().await.map_err(|_| INVALID)? {
                if raw.len() + bytes.len() > MANIFEST {
                    return Err(INVALID);
                }
                raw.extend_from_slice(&bytes);
            }
            drop(field);
            Ok((
                serde_json::from_slice(&raw).map_err(|_| INVALID)?,
                Some(multipart),
            ))
        }
        _ => Err(INVALID),
    }
}

async fn submit(State(s): State<Service>, req: Request) -> Api<(StatusCode, Json<Record>)> {
    let _permit = s.requests.try_acquire().map_err(|_| BUSY)?;
    let (op, upload) = tokio::time::timeout(Duration::from_secs(15), parse(req))
        .await
        .map_err(|_| INVALID)??;
    let (status, record) = match op {
        Operation::Create(task) => (StatusCode::ACCEPTED, s.create(task, upload).await?),
        Operation::Withdraw(op) if upload.is_none() => (StatusCode::OK, s.withdraw(op).await?),
        Operation::Launch(op) if upload.is_none() => (StatusCode::ACCEPTED, s.launch(op).await?),
        Operation::Ack(op) if upload.is_none() => (StatusCode::OK, s.ack(op).await?),
        Operation::Reconcile(op) if upload.is_none() => (StatusCode::OK, s.reconcile(op).await?),
        _ => return Err(INVALID),
    };
    Ok((status, Json(record)))
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Select {
    part: Option<String>,
}

async fn lookup(
    State(s): State<Service>,
    Path(id): Path<String>,
    Query(query): Query<Select>,
) -> Api<Response> {
    let record = s.get(&id).await?;
    if let Some(key) = query.part {
        let p = record
            .result
            .as_ref()
            .and_then(|r| r.outputs.iter().find(|p| p.id == key))
            .ok_or(NOT_FOUND)?;
        let file = files::download(&s.config.state.join("jobs").join(id), p)?;
        let stream = ReaderStream::new(tokio::fs::File::from_std(file));
        return Ok((
            [
                (header::CONTENT_TYPE, "application/octet-stream".to_owned()),
                (header::CONTENT_LENGTH, p.size.to_string()),
            ],
            Body::from_stream(stream),
        )
            .into_response());
    }
    Ok(Json(record).into_response())
}

async fn cancel(State(s): State<Service>, Path(id): Path<String>) -> Api<Json<Record>> {
    Ok(Json(s.cancel(&id).await?))
}
