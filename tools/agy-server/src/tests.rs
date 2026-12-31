use crate::{Config, http::router, jobs::Service, tailnet, wire::*};
use axum::{
    body::{Body, to_bytes},
    extract::ConnectInfo,
    http::{Request, StatusCode, header},
};
use serde_json::{Value, json};
use std::{fs, os::unix::fs::PermissionsExt, path::Path, time::Duration};
use tempfile::TempDir;
use tower::ServiceExt;

const PEER: &str = "100.64.42.101:1157";
const KEY: &str = "synthetic-job-service-fixture-token-1";
const SUCCESS: &str =
    r#"printf '%s\n' '{"event":"result","result":{"status":"SUCCESS","response":"finished"}}'"#;

#[tokio::test]
async fn restart_after_server_closes_a_connection() {
    use tokio::io::AsyncReadExt;

    let addr = "127.0.0.1:0".parse().unwrap();
    let socket = crate::listener_socket(addr).unwrap();
    socket.bind(addr).unwrap();
    let listener = socket.listen(1).unwrap();
    let addr = listener.local_addr().unwrap();
    let mut client = tokio::net::TcpStream::connect(addr).await.unwrap();
    drop(listener.accept().await.unwrap());
    assert_eq!(client.read(&mut [0]).await.unwrap(), 0);
    drop(client);
    drop(listener);
    let replacement = crate::listener_socket(addr).unwrap();
    replacement.bind(addr).unwrap();
    replacement.listen(1).unwrap();
}

struct Fixture {
    dir: TempDir,
    service: Service,
}
fn config(dir: &Path) -> Config {
    Config {
        bind: "100.64.42.100:8798".parse().unwrap(),
        peer: "100.64.42.101".parse().unwrap(),
        token: KEY.to_owned(),
        state: dir.join("state"),
        home: dir.join("home"),
        cli: dir.join("agy"),
        direct_fixture: std::env::var_os("AGY_TEST_SANDBOX").is_none(),
    }
}
impl Fixture {
    fn new(script: &str) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let config = config(dir.path());
        fs::create_dir(&config.state).unwrap();
        fs::create_dir(&config.home).unwrap();
        fs::write(
            &config.cli,
            format!("#!/bin/sh\nset -eu\nIFS= read -r task\n{script}\n"),
        )
        .unwrap();
        fs::set_permissions(&config.cli, fs::Permissions::from_mode(0o700)).unwrap();
        let service = Service::start(config).unwrap();
        Self { dir, service }
    }

    fn reopen(&mut self) {
        self.service = Service::start(config(self.dir.path())).unwrap();
    }
    fn record(&self, id: &str) -> std::path::PathBuf {
        self.service.config.state.join("jobs").join(id)
    }

    async fn call(&self, req: Request<Body>) -> (u16, Vec<u8>) {
        let res = router(self.service.clone()).oneshot(req).await.unwrap();
        let status = res.status().as_u16();
        let bytes = to_bytes(res.into_body(), 2 * 1024 * 1024).await.unwrap();
        (status, bytes.to_vec())
    }
    async fn send(&self, request: Value, expected: u16) -> Value {
        let req = query(
            "POST",
            "/jobs",
            serde_json::to_string(&request).unwrap(),
            "application/json",
        );
        let (status, data) = self.call(req).await;
        assert_eq!(status, expected, "{}", String::from_utf8_lossy(&data));
        serde_json::from_slice(&data).unwrap()
    }

    async fn upload(&self, task: &Value, content: &str, status: u16) -> Value {
        let body = format!(
            "--boundary\r\nContent-Disposition: form-data; name=\"manifest\"\r\n\r\n{task}\r\n--boundary\r\nContent-Disposition: form-data; name=\"part\"; filename=\"../../untrusted\"\r\n\r\n{content}\r\n--boundary--\r\n"
        );
        let (result, bytes) = self
            .call(query(
                "POST",
                "/jobs",
                body,
                "multipart/form-data; boundary=boundary",
            ))
            .await;
        assert_eq!(result, status, "{}", String::from_utf8_lossy(&bytes));
        serde_json::from_slice(&bytes).unwrap()
    }
    async fn get(&self) -> Value {
        let (status, body) = self
            .call(query(
                "GET",
                "/jobs/job1",
                String::new(),
                "application/json",
            ))
            .await;
        assert_eq!(status, 200);
        serde_json::from_slice(&body).unwrap()
    }

    async fn finished(&self) -> Value {
        tokio::time::timeout(Duration::from_secs(10), self.service.drained())
            .await
            .unwrap();
        self.get().await
    }
    async fn wait_for_start(&self, id: &str) {
        let marker = self.record(id).join("work/outputs/started");
        tokio::time::timeout(Duration::from_secs(4), async {
            while !marker.exists() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
    }
    async fn run(&self, task: Value) -> Value {
        let created = self.send(task, 202).await;
        let running = self.send(launch(&created), 202).await;
        assert_eq!(running["status"], "running");
        self.finished().await
    }
}
fn query(method: &str, path: &str, data: String, kind: &str) -> Request<Body> {
    Request::builder()
        .method(method)
        .uri(path)
        .extension(ConnectInfo(PEER.parse::<std::net::SocketAddr>().unwrap()))
        .header(header::AUTHORIZATION, format!("Bearer {KEY}"))
        .header(header::CONTENT_TYPE, kind)
        .body(Body::from(data))
        .unwrap()
}
fn task() -> Value {
    json!({"version":1,"op":"create","job_id":"job1","generation":7,"instructions":"private instructions","expires_at_ms":now()+HOUR,"timeout_ms":5000})
}
fn launch(created: &Value) -> Value {
    json!({"version":1,"op":"launch","job_id":created["job_id"],"generation":7,"digest":created["digest"],"challenge":created["challenge"],"expires_at_ms":now()+15_000})
}
fn ack(record: &Value) -> Value {
    json!({"version":1,"op":"ack","job_id":record["job_id"],"revision":record["revision"],"result_digest":record["result_digest"]})
}
fn with_input() -> Value {
    let mut job = task();
    job["inputs"] = json!([{"id":"part","path":"sub/a.txt","size":3,"sha256":"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"}]);
    job["outputs"] = json!([{"id":"out","path":"report.txt"}]);
    job
}

#[test]
fn accepts_only_tailscale_ranges() {
    for addr in ["100.64.0.1", "100.127.254.255", "fd7a:115c:a1e0::1"] {
        assert!(tailnet(addr.parse().unwrap()))
    }
    for addr in [
        "0.0.0.0",
        "127.0.0.1",
        "100.63.255.254",
        "100.128.0.1",
        "192.168.1.10",
        "::",
        "::1",
        "fd00::5",
        "::ffff:100.64.42.101",
    ] {
        assert!(!tailnet(addr.parse().unwrap()))
    }
}
#[tokio::test]
async fn verifies_source_and_credential_before_any_request() {
    let f = Fixture::new(SUCCESS);
    for (method, path) in [
        ("POST", "/jobs"),
        ("POST", "/jobs/job1/cancel"),
        ("GET", "/jobs/job1"),
    ] {
        let req = || query(method, path, String::new(), "application/json");
        let mut bad = req();
        bad.headers_mut()
            .insert(header::AUTHORIZATION, "Bearer invalid".parse().unwrap());
        assert_eq!(f.call(bad).await.0, StatusCode::FORBIDDEN);
        let mut peer = req();
        peer.extensions_mut().insert(ConnectInfo(
            "100.65.1.1:1157".parse::<std::net::SocketAddr>().unwrap(),
        ));
        assert_eq!(f.call(peer).await.0, 403);
        let mut origin = req();
        origin
            .headers_mut()
            .insert(header::ORIGIN, "https://example.invalid".parse().unwrap());
        assert_eq!(f.call(origin).await.0, 403);
    }
}

#[tokio::test]
async fn launch_requires_the_same_generation_digest_and_a_fresh_grant() {
    let f = Fixture::new(SUCCESS);
    let job = task();
    let staged = f.send(job.clone(), 202).await;
    assert_eq!(staged["status"], "staged");
    assert!(staged.get("instructions").is_none());
    assert_eq!(staged, f.send(job.clone(), 202).await);
    let mut conflict = job.clone();
    conflict["instructions"] = json!("other");
    f.send(conflict, 409).await;
    for (k, v) in [
        ("generation", json!(6)),
        ("digest", json!("wrong")),
        ("challenge", json!("wrong")),
        ("expires_at_ms", json!(now() - 1)),
        ("expires_at_ms", json!(now() + HOUR)),
    ] {
        let mut grant = launch(&staged);
        grant[k] = v;
        f.send(grant, 409).await;
    }
    assert_eq!(f.get().await, staged);
    let mut other = job.clone();
    other["job_id"] = json!("job2");
    f.send(other.clone(), 429).await;
    let grant = launch(&staged);
    f.send(grant.clone(), 202).await;
    let done = f.finished().await;
    assert_eq!(done["status"], "completed", "{done}");
    assert_eq!(done["result"]["text"], "finished");
    assert_eq!(done, f.send(grant, 202).await);
    let mut bad_ack = ack(&done);
    bad_ack["result_digest"] = json!("wrong");
    f.send(bad_ack, 409).await;
    assert_eq!(f.get().await, done);
    let receipt = f.send(ack(&done), 200).await;
    assert!(receipt.get("result").is_none());
    assert!(receipt["acknowledged"].as_bool().unwrap());
    assert_eq!(receipt, f.send(ack(&done), 200).await);
    assert_eq!(receipt, f.send(job, 202).await);
    assert!(!f.record("job1").join("work").exists());
    f.send(other, 202).await;
}
#[tokio::test]
async fn request_validation_limits_files_paths_and_execution() {
    let f = Fixture::new(SUCCESS);
    for (key, value) in [
        ("instructions", json!("  ")),
        ("timeout_ms", json!(4 * HOUR + 1)),
        ("version", json!(2)),
        ("op", json!("exec")),
        ("args", json!(["anything"])),
        ("job_id", json!("../secret")),
        ("expires_at_ms", json!(now() - 1)),
        ("generation", json!(0)),
        (
            "outputs",
            json!([{"id":"x","path":"p"},{"id":"y","path":"p/q"}]),
        ),
        (
            "inputs",
            json!([{"id":"x","path":"secret","size":100*1024*1024+1,"sha256":"a".repeat(64)}]),
        ),
    ] {
        let mut job = task();
        job[key] = value;
        f.send(job, 400).await;
    }
    for path in [
        "/absolute",
        "./x",
        "..",
        "x/../y",
        "file:stream",
        "a//b",
        "p\\..\\file",
        "\n",
    ] {
        let mut job = with_input();
        job["outputs"][0]["path"] = json!(path);
        f.upload(&job, "abc", 400).await;
    }
    assert!(!f.record("job1").exists());
}

async fn incomplete_upload(
    f: &Fixture,
    job: &Value,
) -> (
    tokio::io::DuplexStream,
    tokio::task::JoinHandle<axum::response::Response>,
) {
    use tokio::io::AsyncWriteExt;
    let (mut writer, reader) = tokio::io::duplex(8192);
    let mut request = query(
        "POST",
        "/jobs",
        String::new(),
        "multipart/form-data; boundary=boundary",
    );
    *request.body_mut() = Body::from_stream(tokio_util::io::ReaderStream::new(reader));
    let service = router(f.service.clone());
    let upload = tokio::spawn(async move { service.oneshot(request).await.unwrap() });
    let first = format!(
        "--boundary\r\nContent-Disposition: form-data; name=\"manifest\"\r\n\r\n{job}\r\n--boundary\r\nContent-Disposition: form-data; name=\"part\"\r\n\r\na"
    );
    writer.write_all(first.as_bytes()).await.unwrap();
    let uploads = f.service.config.state.join("uploads");
    tokio::time::timeout(Duration::from_secs(3), async {
        while !fs::read_dir(&uploads)
            .unwrap()
            .any(|entry| entry.unwrap().path().join("work/inputs/sub/a.txt").exists())
        {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap();
    (writer, upload)
}

#[tokio::test]
async fn a_disconnected_upload_releases_the_slot_without_publishing_a_receipt() {
    let f = Fixture::new(SUCCESS);
    let job = with_input();
    let (_writer, upload) = incomplete_upload(&f, &job).await;
    upload.abort();
    assert!(upload.await.unwrap_err().is_cancelled());
    assert_eq!(
        f.service.cancel("job1").await.err().unwrap().0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(f.upload(&job, "abc", 202).await["status"], "staged");
}

#[tokio::test]
async fn cancelling_an_upload_persists_only_the_cancelled_receipt() {
    use tokio::io::AsyncWriteExt;
    let mut f = Fixture::new(SUCCESS);
    let job = with_input();
    let (mut writer, upload) = incomplete_upload(&f, &job).await;
    assert_eq!(
        f.service.cancel("other").await.err().unwrap().0,
        StatusCode::NOT_FOUND
    );
    let (status, bytes) = f
        .call(query(
            "POST",
            "/jobs/job1/cancel",
            String::new(),
            "application/json",
        ))
        .await;
    assert_eq!(status, 200);
    let receipt: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(receipt["status"], "cancelled");
    assert!(receipt.get("challenge").is_none());
    let response = tokio::time::timeout(Duration::from_secs(3), upload)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(response.status(), StatusCode::ACCEPTED);
    let bytes = to_bytes(response.into_body(), 4096).await.unwrap();
    assert_eq!(serde_json::from_slice::<Value>(&bytes).unwrap(), receipt);
    assert!(writer.write_all(b"bc\r\n--boundary--\r\n").await.is_err());
    assert_eq!(
        fs::read_dir(f.service.config.state.join("uploads"))
            .unwrap()
            .count(),
        0
    );
    assert!(!f.record("job1").join("work").exists());
    let mut next = task();
    next["job_id"] = json!("next");
    let staged = f.send(next, 202).await;
    f.send(launch(&staged), 202).await;
    f.service.drained().await;
    assert_eq!(
        f.service.get("next").await.unwrap().status,
        Status::Completed
    );
    f.reopen();
    assert_eq!(f.upload(&job, "abc", 202).await, receipt);
}

#[tokio::test]
async fn withdrawal_before_the_manifest_stops_a_delayed_upload_across_restart() {
    let mut f = Fixture::new(SUCCESS);
    let job = with_input();
    let request = withdraw(&job);
    let receipt = f.send(request.clone(), 200).await;
    assert_eq!(receipt["status"], "cancelled");
    assert!(receipt.get("challenge").is_none());
    f.reopen();
    assert_eq!(f.upload(&job, "abc", 202).await, receipt);
    assert_eq!(f.send(request, 200).await, receipt);
    assert!(!f.record("job1").join("work").exists());
    let mut different = job;
    different["instructions"] = json!("another request");
    f.upload(&different, "abc", 409).await;
}

fn withdraw(job: &Value) -> Value {
    let mut fields = job.clone();
    fields.as_object_mut().unwrap().remove("op");
    let create: Create = serde_json::from_value(fields).unwrap();
    json!({"version":1, "op":"withdraw", "job_id":create.job_id, "generation":create.generation,
        "digest":digest(&create), "expires_at_ms":create.expires_at_ms})
}

#[tokio::test]
async fn withdrawal_matches_the_pending_upload_and_never_overwrites_a_launched_job() {
    let f = Fixture::new(SUCCESS);
    let job = with_input();
    let (_writer, upload) = incomplete_upload(&f, &job).await;
    let request = withdraw(&job);
    let mut wrong = request.clone();
    wrong["generation"] = json!(8);
    f.send(wrong, 409).await;
    let receipt = f.send(request, 200).await;
    assert_eq!(receipt["status"], "cancelled");
    let response = tokio::time::timeout(Duration::from_secs(3), upload)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(response.status(), StatusCode::ACCEPTED);
    assert_eq!(f.get().await, receipt);
    let mut next = task();
    next["job_id"] = json!("next");
    let staged = f.send(next.clone(), 202).await;
    f.send(launch(&staged), 202).await;
    f.send(withdraw(&next), 409).await;
    f.service.drained().await;
    assert_eq!(
        f.service.get("next").await.unwrap().status,
        Status::Completed
    );
}

#[tokio::test]
async fn creation_releases_an_expired_staged_slot_without_a_sweep() {
    let f = Fixture::new(SUCCESS);
    let mut staged = f.upload(&with_input(), "abc", 202).await;
    staged["expires_at_ms"] = json!(now() - 1);
    fs::write(f.record("job1").join("record.json"), staged.to_string()).unwrap();
    let mut next = task();
    next["job_id"] = json!("next");
    assert_eq!(f.send(next, 202).await["status"], "staged");
    assert!(!f.record("job1").join("work").exists());
    assert_eq!(f.get().await["status"], "expired");
    assert_eq!(f.send(launch(&staged), 202).await["status"], "expired");
}

#[tokio::test]
async fn multipart_checks_inputs_and_streams_only_requested_outputs() {
    let cli = format!(
        r#"
test "$*" = '--input-format stream-json --output-format stream-json --disable-slash-commands --print-timeout 5000ms'
case "$task" in *"private instructions"*"abc"*|*"abc"*"private instructions"*) ;; *) exit 1;; esac
if read -r extra; then exit 1; fi
test -z "${{AGY_TOKEN_FILE:-}}"
test -z "${{AGY_STATE_DIR:-}}"
grep -q 'private instructions' brief.json
cat inputs/sub/a.txt >outputs/report.txt
{SUCCESS}"#
    );
    let f = Fixture::new(&cli);
    let job = with_input();
    f.upload(&job, "bad", 400).await;
    f.upload(&job, "abcd", 400).await;
    assert_eq!(
        fs::read_dir(f.service.config.state.join("uploads"))
            .unwrap()
            .count(),
        0
    );
    let created = f.upload(&job, "abc", 202).await;
    f.send(launch(&created), 202).await;
    let done = f.finished().await;
    assert_eq!(done["status"], "completed", "{done}");
    assert_eq!(
        done["result"]["outputs"][0]["sha256"],
        job["inputs"][0]["sha256"]
    );
    let part = || {
        query(
            "GET",
            "/jobs/job1?part=out",
            String::new(),
            "application/json",
        )
    };
    assert_eq!(f.call(part()).await, (200, b"abc".to_vec()));
    assert_eq!(
        f.call(query(
            "GET",
            "/jobs/job1?part=part",
            String::new(),
            "application/json"
        ))
        .await
        .0,
        404
    );
    f.send(ack(&done), 200).await;
    assert_eq!(f.call(part()).await.0, 404);
}

#[tokio::test]
async fn only_nonempty_requested_files_are_delivered_on_a_partial_result() {
    let script = format!(
        "echo done >outputs/report.txt; touch outputs/empty.txt; echo ignored >outputs/other.txt\n{SUCCESS}"
    );
    let f = Fixture::new(&script);
    let mut job = task();
    job["outputs"] = json!([
        {"id":"report","path":"report.txt"},
        {"id":"empty","path":"empty.txt"},
        {"id":"missing","path":"missing.txt"}
    ]);
    let done = f.run(job).await;
    assert_eq!(done["status"], "partial");
    assert_eq!(done["code"], "missing_output");
    let outputs = done["result"]["outputs"].as_array().unwrap();
    assert_eq!(outputs.len(), 1);
    assert_eq!(outputs[0]["id"], "report");
    let parts = f.record("job1").join("parts");
    assert_eq!(fs::read_dir(&parts).unwrap().count(), 1);
    assert_eq!(fs::read(parts.join("report")).unwrap(), b"done\n");
    f.send(ack(&done), 200).await;
    assert!(!parts.exists());
}

#[tokio::test]
async fn stale_inputs_and_output_links_never_cross_the_boundary() {
    let f = Fixture::new(SUCCESS);
    let staged = f.upload(&with_input(), "abc", 202).await;
    fs::write(f.record("job1").join("work/inputs/sub/a.txt"), "xyz").unwrap();
    f.send(launch(&staged), 202).await;
    assert_eq!(f.finished().await["code"], "input_changed");

    for (script, expected) in [
        ("ln -s /etc/hosts outputs/report.txt", "invalid_output"),
        (
            "touch outputs/y; ln outputs/y outputs/report.txt",
            "invalid_output",
        ),
        ("true", "missing_output"),
    ] {
        let f = Fixture::new(&format!("{script}\n{SUCCESS}"));
        let created = f.upload(&with_input(), "abc", 202).await;
        f.send(launch(&created), 202).await;
        assert_eq!(f.finished().await["code"], expected);
    }
}

#[tokio::test]
async fn expired_content_keeps_the_receipt() {
    let f = Fixture::new(SUCCESS);
    let mut job = task();
    job["retention_ms"] = json!(10);
    let created = f.send(job.clone(), 202).await;
    f.send(launch(&created), 202).await;
    f.service.drained().await;
    tokio::time::sleep(Duration::from_millis(20)).await;
    f.service.sweep().await.unwrap();
    let receipt = f.get().await;
    assert_eq!(receipt["status"], "completed");
    assert!(receipt.get("result").is_none());
    assert_eq!(receipt, f.send(job, 202).await);
    assert!(!f.record("job1").join("work").exists())
}

#[tokio::test]
async fn receipt_retirement_keeps_partial_deletes_outside_the_live_job_index() {
    let mut f = Fixture::new(SUCCESS);
    f.send(task(), 202).await;
    f.service.cancel("job1").await.unwrap();
    let mut record = f.get().await;
    record["expires_at_ms"] = json!(now() - 8 * DAY);
    record["updated_at_ms"] = json!(now() - 8 * DAY);
    fs::write(f.record("job1").join("record.json"), record.to_string()).unwrap();

    let uploads = f.service.config.state.join("uploads");
    fs::remove_dir(&uploads).unwrap();
    assert!(f.service.sweep().await.is_err());
    assert_eq!(f.get().await, record);
    fs::create_dir(&uploads).unwrap();
    f.service.sweep().await.unwrap();
    assert!(!f.record("job1").exists());

    let leftover = uploads.join("staging-expired-job1");
    fs::create_dir(&leftover).unwrap();
    let mut another = task();
    another["job_id"] = json!("job2");
    f.send(another, 202).await;
    f.reopen();
    assert!(!leftover.exists());
    assert_eq!(f.service.get("job2").await.unwrap().status, Status::Staged);
}

#[tokio::test]
async fn cancel_and_ack_enforce_retention_even_before_the_next_sweep() {
    for cancel in [true, false] {
        let f = Fixture::new(SUCCESS);
        let mut record = f.run(task()).await;
        record["updated_at_ms"] = json!(now() - DAY);
        fs::write(f.record("job1").join("record.json"), record.to_string()).unwrap();
        if cancel {
            let reply = f.service.cancel("job1").await.unwrap();
            assert!(reply.result.is_none());
        } else {
            f.send(ack(&record), 409).await;
        }
        let expired = f.get().await;
        assert_eq!(expired["result_digest"], record["result_digest"]);
        assert_eq!(expired["acknowledged"], false);
        assert!(expired.get("result").is_none());
    }
}

#[tokio::test]
async fn reconcile_requires_the_exact_expired_receipt_and_survives_a_lost_reply() {
    for partial in [false, true] {
        let mut f = Fixture::new(SUCCESS);
        let mut job = task();
        if partial {
            job["outputs"] = json!([{"id":"missing","path":"missing.txt"}]);
        }
        let mut done = f.run(job).await;
        let revision = done["revision"].as_u64().unwrap();
        let mut request = json!({
            "version":1, "op":"reconcile", "job_id":"job1", "generation":7,
            "digest":done["digest"], "status":done["status"], "result_digest":done["result_digest"],
            "revision":revision
        });
        f.send(request.clone(), 409).await;
        assert_eq!(f.get().await, done);
        done["updated_at_ms"] = json!(now() - DAY);
        fs::write(f.record("job1").join("record.json"), done.to_string()).unwrap();
        let expired = f.get().await;
        assert_eq!(expired["revision"], revision + 1);
        assert_eq!(expired["acknowledged"], false);
        request["revision"] = json!(revision + 1);
        for (field, value) in [
            ("digest", json!("0".repeat(64))),
            ("generation", json!(6)),
            ("result_digest", json!("0".repeat(64))),
            ("revision", json!(revision)),
            ("revision", json!(revision + 2)),
            (
                "status",
                json!(if partial { "completed" } else { "partial" }),
            ),
        ] {
            let mut wrong = request.clone();
            wrong[field] = value;
            f.send(wrong, 409).await;
        }
        f.send(ack(&expired), 409).await;
        assert_eq!(f.get().await, expired);
        let reconciled = f.send(request.clone(), 200).await;
        assert_eq!(reconciled["revision"], revision + 2);
        assert_eq!(reconciled["acknowledged"], true);
        assert_eq!(reconciled["reconciled"], true);
        assert_eq!(reconciled["result_digest"], done["result_digest"]);
        assert_eq!(reconciled["status"], done["status"]);
        assert!(reconciled.get("result").is_none());
        f.reopen();
        assert_eq!(f.send(request, 200).await, reconciled);
        f.send(ack(&expired), 409).await;
    }
}

#[tokio::test]
async fn restart_rotates_staged_grants_and_quarantines_unresolved_workers() {
    let mut f = Fixture::new(SUCCESS);
    let first = f.send(task(), 202).await;
    f.reopen();
    let rotated = f.get().await;
    assert_eq!(rotated["status"], "staged");
    assert_ne!(rotated["challenge"], first["challenge"]);
    f.send(launch(&first), 409).await;
    let mut running = rotated;
    running["status"] = json!("running");
    running["challenge"] = Value::Null;
    fs::write(f.record("job1").join("record.json"), running.to_string()).unwrap();
    f.reopen();
    assert_eq!(f.get().await["code"], "worker_interrupted");
    let mut another = task();
    another["job_id"] = json!("job2");
    f.send(another.clone(), 429).await;
    f.reopen();
    f.send(another.clone(), 429).await;
    f.service.confirm_stopped("job1").await.unwrap();
    f.reopen();
    f.send(another, 202).await;
    assert_eq!(f.get().await["status"], "uncertain");
}

#[tokio::test]
async fn cancellation_prevents_replay_and_joins_the_worker_before_releasing_the_slot() {
    let f = Fixture::new("touch outputs/started\nexec sleep 30");
    let staged = f.send(task(), 202).await;
    let cancel = || {
        query(
            "POST",
            "/jobs/job1/cancel",
            String::new(),
            "application/json",
        )
    };
    for _ in 0..2 {
        assert_eq!(f.call(cancel()).await.0, 200)
    }
    assert_eq!(f.send(launch(&staged), 202).await["status"], "cancelled");
    let mut next = task();
    next["job_id"] = json!("job2");
    let staged = f.send(next, 202).await;
    let grant = launch(&staged);
    let (a, b) = tokio::join!(f.send(grant.clone(), 202), f.send(grant, 202));
    assert_eq!(a, b);
    assert_eq!(f.call(cancel()).await.0, 200);
    f.wait_for_start("job2").await;
    let mut another = task();
    another["job_id"] = json!("job3");
    f.send(another.clone(), 429).await;
    let (status, data) = f
        .call(query(
            "POST",
            "/jobs/job2/cancel",
            String::new(),
            "application/json",
        ))
        .await;
    assert_eq!(status, 200);
    assert_eq!(
        serde_json::from_slice::<Value>(&data).unwrap()["status"],
        "stopping"
    );
    f.service.drained().await;
    let terminal = f.service.get("job2").await.unwrap();
    assert_eq!(terminal.status, Status::Cancelled, "{:?}", terminal.code);
    f.send(another, 202).await;
}

#[tokio::test]
async fn cancellation_stops_the_matching_worker_even_when_its_receipt_is_unreadable() {
    let mut f = Fixture::new("touch outputs/started\nexec sleep 30");
    let mut job = task();
    job["timeout_ms"] = json!(60_000);
    let staged = f.send(job, 202).await;
    f.send(launch(&staged), 202).await;
    f.wait_for_start("job1").await;
    let dir = f.record("job1");
    let record = dir.join("record.json");
    let saved = dir.join("saved.json");
    fs::rename(&record, &saved).unwrap();
    assert!(f.service.cancel("job1").await.is_err());
    tokio::time::timeout(Duration::from_secs(5), f.service.drained())
        .await
        .unwrap();
    fs::rename(saved, record).unwrap();
    let mut another = task();
    another["job_id"] = json!("job2");
    f.send(another.clone(), 429).await;
    f.reopen();
    assert_eq!(f.get().await["code"], "worker_interrupted");
    f.send(another, 429).await;
}

#[tokio::test]
async fn shutdown_discards_staged_inputs_after_a_verified_worker_stop() {
    let mut f = Fixture::new("touch outputs/started\nexec sleep 30");
    let staged = f.upload(&with_input(), "abc", 202).await;
    f.send(launch(&staged), 202).await;
    f.wait_for_start("job1").await;
    f.service.stop().await;
    assert_eq!(f.finished().await["status"], "cancelled");
    assert!(!f.record("job1").join("work").exists());
    let mut another = task();
    another["job_id"] = json!("job2");
    f.send(another.clone(), 429).await;
    f.reopen();
    assert_eq!(f.get().await["status"], "cancelled");
    f.send(another, 202).await;
}

#[tokio::test]
async fn hard_deadline_and_output_limits_are_conservative() {
    let mut short = task();
    short["timeout_ms"] = json!(250);
    let f = Fixture::new("exec sleep 30");
    let stopped = f.run(short).await;
    assert_eq!(stopped["status"], "uncertain");
    assert_eq!(stopped["code"], "timeout");
    let huge = Fixture::new("head -c 1500000 /dev/zero");
    assert_eq!(huge.run(task()).await["code"], "output_limit");
    let huge = Fixture::new("head -c 70000 /dev/zero >&2");
    assert_eq!(huge.run(task()).await["code"], "output_limit");
}

#[tokio::test]
async fn remaining_quota_diagnostics_preserve_successful_outputs() {
    let f = Fixture::new(&format!(
        "echo 'Rate limit remaining: 120' >&2\nprintf 'data' >outputs/report.txt\n{SUCCESS}"
    ));
    let mut job = task();
    job["outputs"] = json!([{"id":"file","path":"report.txt"}]);
    let done = f.run(job).await;
    assert_eq!(done["status"], "completed", "{done}");
    let part = query(
        "GET",
        "/jobs/job1?part=file",
        String::new(),
        "application/json",
    );
    assert_eq!(f.call(part).await, (200, b"data".to_vec()));
}

#[tokio::test]
async fn diagnostics_do_not_leak_and_skipped_writes_are_partial() {
    let skipped = format!("echo 'permission denied for private operation' >&2\n{SUCCESS}");
    let exhausted = format!("echo 'Rate limit exceeded' >&2\n{SUCCESS}");
    for (script, status, code) in [
        (skipped.as_str(), "partial", "permission_denied"),
        (exhausted.as_str(), "failed", "rate_limited"),
        (
            "echo 'authentication required: private diagnostic' >&2; exit 1",
            "failed",
            "auth_required",
        ),
        (
            "echo '{\"event\":\"result\",\"result\":{\"status\":\"ERROR\",\"error\":\"rate limit\"}}'",
            "failed",
            "rate_limited",
        ),
        (
            "echo '{\"event\":\"result\",\"result\":{\"status\":\"WAITING\"}}'",
            "failed",
            "waiting",
        ),
        (
            "echo 'private malformed data'",
            "uncertain",
            "invalid_response",
        ),
        (
            "echo '{\"event\":\"result\",\"result\":{\"status\":\"RUNNING\"}}'",
            "uncertain",
            "interrupted",
        ),
        (
            "echo '{\"event\":\"result\",\"result\":{\"status\":\"CANCELED\"}}'",
            "cancelled",
            "cancelled",
        ),
        (
            "echo '{\"event\":\"result\",\"result\":{\"status\":\"SUCCESS\",\"response\":\"private text\"}}'; exit 1",
            "uncertain",
            "invalid_response",
        ),
    ] {
        let r = Fixture::new(script).run(task()).await;
        assert_eq!(r["status"], status, "{r}");
        assert_eq!(r["code"], code);
        assert!(!r.to_string().contains("private"));
    }
}

#[tokio::test]
async fn sandbox_keeps_inputs_read_only_and_terminates_detached_descendants() {
    if std::env::var_os("AGY_TEST_SANDBOX").is_none() {
        return;
    }
    let f = Fixture::new(&format!(
        r#"
test ! -e ../record.json
test ! -w brief.json
test ! -w inputs/sub/a.txt
test -w outputs
setsid /bin/sh -c 'sleep 0.5; touch /home/agy/detached' >/dev/null 2>&1 &
touch /home/agy/started
cp inputs/sub/a.txt outputs/report.txt
{SUCCESS}"#
    ));
    let staged = f.upload(&with_input(), "abc", 202).await;
    f.send(launch(&staged), 202).await;
    let r = f.finished().await;
    assert_eq!(r["status"], "completed", "{r}");
    assert!(f.service.config.home.join("started").exists());
    tokio::time::sleep(Duration::from_millis(850)).await;
    assert!(!f.service.config.home.join("detached").exists());
}

#[tokio::test]
#[ignore = "requires the Main development dependencies"]
async fn main_transport() {
    let fixture = Fixture::new(&format!(
        r#"
if test -f inputs/question.txt; then
    test "$(cat inputs/question.txt)" = "Which words are repeated?"
    test "$(cat inputs/message.txt)" = "A private fixture line"
    grep -q '/work/inputs/question.txt' brief.json
    if grep -q 'Which words' brief.json; then exit 1; fi
    case "$2" in *"Which words"*) exit 1;; esac
elif test -f inputs/project/image.bin; then
    cp inputs/project/image.bin outputs/result.bin
else
    grep -q 'private instructions' brief.json
fi
{SUCCESS}"#
    ));
    let job = task();
    let mut done = fixture.run(job.clone()).await;
    assert_eq!(done["status"], "completed");
    let expired_ref = json!({
        "id":job["job_id"], "generation":job["generation"], "digest":done["digest"],
        "expires":job["expires_at_ms"], "executionMs":job["timeout_ms"], "inputs":[], "outputs":[]
    });
    done["updated_at_ms"] = json!(now() - DAY);
    fs::write(fixture.record("job1").join("record.json"), done.to_string()).unwrap();
    let socket = fixture.dir.path().join("integration.sock");
    let listener = tokio::net::UnixListener::bind(&socket).unwrap();
    let router = router(fixture.service.clone()).layer(axum::Extension(ConnectInfo(
        PEER.parse::<std::net::SocketAddr>().unwrap(),
    )));
    let service = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let status = tokio::process::Command::new("pnpm")
        .current_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join("../.."))
        .args([
            "exec",
            "vitest",
            "run",
            "server/agy/client.test.ts",
            "-t",
            "Main and Second",
        ])
        .env("OPENBOT_TEST_AGY_SOCKET", &socket)
        .env("OPENBOT_TEST_AGY_EXPIRED_REF", expired_ref.to_string())
        .status()
        .await
        .unwrap();
    service.abort();
    assert!(status.success());
    for id in ["fixture-42", "fixture-question"] {
        let record = fixture.service.get(id).await.unwrap();
        assert!(record.acknowledged && record.result.is_none());
    }
    let record = fixture.service.get("job1").await.unwrap();
    assert!(record.reconciled && record.acknowledged && record.result.is_none());
}

#[tokio::test]
async fn one_stream_result_keeps_usage_after_acknowledgement() {
    let f = Fixture::new(
        r#"
echo '{"event":"init"}'
echo '{"event":"delta","text":"not a final reply"}'
echo '{"event":"result","result":{"status":"SUCCESS","response":"done","usage":{"input_tokens":112,"output_tokens":13,"thinking_tokens":2,"cache_read_tokens":88,"total_tokens":125,"user_email":"private"}}}'
"#,
    );
    let done = f.run(task()).await;
    assert_eq!(done["status"], "completed");
    assert_eq!(done["result"]["text"], "done");
    assert_eq!(done["usage"]["cache_read_tokens"], 88);
    assert!(!done.to_string().contains("private"));
    assert_eq!(f.send(ack(&done), 200).await["usage"], done["usage"]);
}

#[tokio::test]
async fn denied_and_duplicate_results_cannot_deliver_an_empty_or_ambiguous_answer() {
    for (script, code) in [
        (
            r#"echo '{"event":"result","result":{"status":"SUCCESS","response":"","denied_actions":[{"tool":"view_file"}]}}'"#,
            "permission_denied",
        ),
        (
            r#"echo '{"event":"result","result":{"status":"SUCCESS","response":""}}'"#,
            "empty_response",
        ),
        (
            r#"echo '{"event":"result","result":{"status":"SUCCESS","response":"A"}}'
echo '{"event":"result","result":{"status":"SUCCESS","response":"B"}}'"#,
            "invalid_response",
        ),
    ] {
        let done = Fixture::new(script).run(task()).await;
        assert_eq!(done["code"], code);
        assert!(done.get("result").is_none());
    }
}

#[tokio::test]
async fn structured_outputs_use_only_the_requested_flat_paths() {
    let mut job = task();
    job["outputs"] = json!([{"id":"artifact_1","path":"review.md"}]);
    let f = Fixture::new(
        r#"
test "$1" = '--json-schema'
echo '{"event":"result","result":{"status":"SUCCESS","response":"raw","structured_output":{"response":"reviewed","artifact_1":"hello"}}}'
"#,
    );
    let done = f.run(job.clone()).await;
    assert_eq!(done["status"], "completed", "{done}");
    assert_eq!(done["result"]["text"], "reviewed");
    assert_eq!(
        fs::read(f.record("job1").join("parts/artifact_1")).unwrap(),
        b"hello"
    );
    for extra in ["", "touch outputs/review.md"] {
        let f = Fixture::new(&format!(
            r#"{extra}
echo '{{"event":"result","result":{{"status":"SUCCESS","structured_output":{{"response":"ok","artifact_1":"data"{}}}}}}}'"#,
            if extra.is_empty() {
                r#","../unexpected":"bad""#
            } else {
                ""
            }
        ));
        let done = f.run(job.clone()).await;
        assert_eq!(done["code"], "invalid_output");
        assert!(done.get("result").is_none());
    }
}

#[test]
fn a_full_reference_cannot_displace_the_question_or_inline_binary_data() {
    use sha2::{Digest, Sha256};
    let root = tempfile::tempdir().unwrap();
    fs::create_dir(root.path().join("inputs")).unwrap();
    let mut job = task();
    job.as_object_mut().unwrap().remove("op");
    let mut parts = vec![];
    for (id, data) in [
        ("binary", vec![0, 1]),
        ("message", vec![b'a'; 65536]),
        ("question", b"Which?".to_vec()),
        ("extra", vec![b'x']),
    ] {
        let path = format!("{id}.txt");
        fs::write(root.path().join("inputs").join(&path), &data).unwrap();
        parts.push(json!({"id":id,"path":path,"size":data.len(),"sha256":format!("{:x}", Sha256::digest(&data))}));
    }
    job["inputs"] = json!(parts);
    let inputs =
        crate::files::checked_inputs(root.path(), &serde_json::from_value(job).unwrap()).unwrap();
    assert!(inputs[0].get("text").is_none());
    assert_eq!(inputs[1]["text"].as_str().unwrap().len(), 65536);
    assert_eq!(inputs[2]["text"], "Which?");
    assert!(inputs[3].get("text").is_none());
}

#[tokio::test]
async fn output_verification_failure_preserves_provider_usage() {
    let f = Fixture::new(
        r#"
ln -s /etc/hosts outputs/report.txt
echo '{"event":"result","result":{"status":"SUCCESS","response":"done","usage":{"input_tokens":107,"output_tokens":4}}}'
"#,
    );
    let mut job = task();
    job["outputs"] = json!([{"id":"report","path":"report.txt"}]);
    let done = f.run(job).await;
    assert_eq!(done["code"], "invalid_output");
    assert_eq!(done["usage"]["input_tokens"], 107);
    assert!(done.get("result").is_none());
}
