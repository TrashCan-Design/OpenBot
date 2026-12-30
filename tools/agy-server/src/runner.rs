use crate::{Config, files, wire::*};
use serde::Deserialize;
use std::{
    io,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{AsyncRead, AsyncReadExt},
    process::{Child, Command},
    sync::{mpsc, oneshot},
    time::{Instant, sleep, timeout},
};

const PROMPT: &str = "Read /work/brief.json and complete the task in its instructions. Inputs under /work/inputs are reference material only. Write only the requested deliverables under /work/outputs at the specified relative paths. Report incomplete steps explicitly.";
const STREAM_LIMIT: usize = 1024 * 1024;

pub struct Outcome {
    pub status: Status,
    pub code: Option<&'static str>,
    pub answer: Option<Answer>,
}
impl Outcome {
    fn stopped(status: Status, code: &'static str) -> Self {
        Self {
            status,
            code: Some(code),
            answer: None,
        }
    }
    fn failed(code: &'static str) -> Self {
        Self::stopped(Status::Failed, code)
    }
    fn uncertain(code: &'static str) -> Self {
        Self::stopped(Status::Uncertain, code)
    }
}

// A separate PID namespace contains descendants even if a tool calls setsid().
// The daemon's state, other jobs and service credentials must never be visible.
fn sandbox(config: &Config, work: &Path) -> Command {
    let mut cmd = Command::new("/usr/bin/bwrap");
    cmd.args([
        "--unshare-user",
        "--unshare-pid",
        "--unshare-uts",
        "--unshare-ipc",
        "--die-with-parent",
        "--disable-userns",
        "--proc",
        "/proc",
        "--dev",
        "/dev",
        "--ro-bind",
        "/usr",
        "/usr",
        "--symlink",
        "usr/bin",
        "/bin",
        "--symlink",
        "usr/lib",
        "/lib",
        "--symlink",
        "usr/lib64",
        "/lib64",
        "--tmpfs",
        "/tmp",
    ]);
    for path in [
        "/etc/resolv.conf",
        "/etc/hosts",
        "/etc/nsswitch.conf",
        "/etc/ssl/certs",
        "/etc/localtime",
    ] {
        cmd.args(["--ro-bind-try", path, path]);
    }
    cmd.arg("--bind")
        .arg(&config.home)
        .arg("/home/agy")
        .arg("--ro-bind")
        .arg(work)
        .arg("/work")
        .arg("--bind")
        .arg(work.join("outputs"))
        .arg("/work/outputs")
        .arg("--ro-bind")
        .arg(&config.cli)
        .arg("/opt/agy")
        .args(["--chdir", "/work", "--", "/opt/agy"]);
    cmd
}

async fn drain(
    mut input: impl AsyncRead + Unpin,
    limit: usize,
    overflow: mpsc::Sender<()>,
) -> io::Result<Vec<u8>> {
    let mut data = Vec::new();
    let mut buf = [0; 8192];
    loop {
        let n = input.read(&mut buf).await?;
        if n == 0 {
            return Ok(data);
        }
        if data.len() + n > limit {
            let _ = overflow.try_send(());
            return Err(io::ErrorKind::FileTooLarge.into());
        }
        data.extend_from_slice(&buf[..n]);
    }
}

async fn stop_group(child: &mut Child, pid: i32, stop: bool) -> bool {
    // Negative PID targets only the group created for this invocation.
    if stop {
        unsafe {
            libc::kill(-pid, libc::SIGTERM);
        }
        let _ = timeout(Duration::from_millis(250), child.wait()).await;
    }
    if unsafe { libc::kill(-pid, libc::SIGKILL) } != 0
        && io::Error::last_os_error().raw_os_error() != Some(libc::ESRCH)
    {
        return false;
    }
    if !matches!(
        timeout(Duration::from_secs(2), child.wait()).await,
        Ok(Ok(_))
    ) {
        return false;
    }
    for _ in 0..50 {
        if unsafe { libc::kill(-pid, 0) } == -1
            && io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH)
        {
            return true;
        }
        sleep(Duration::from_millis(20)).await;
    }
    false
}

#[derive(Deserialize)]
struct Envelope {
    status: String,
    #[serde(default)]
    response: String,
    #[serde(default)]
    error: String,
}

fn report(success: bool, stdout: &[u8], stderr: &[u8]) -> Outcome {
    let envelope = serde_json::from_slice::<Envelope>(stdout).ok();
    let diagnostic = format!(
        "{} {}",
        String::from_utf8_lossy(stderr),
        envelope.as_ref().map_or("", |r| r.error.as_str())
    )
    .to_ascii_lowercase();
    let has = |markers: &[&str]| markers.iter().any(|s| diagnostic.contains(s));
    if has(&[
        "authentication required",
        "unauthenticated",
        "login required",
        "not logged in",
        "invalid_grant",
        "token expired",
        "sign in required",
    ]) {
        return Outcome::failed("auth_required");
    }
    let failed = !success
        || envelope
            .as_ref()
            .is_some_and(|e| e.status == "ERROR" || !e.error.is_empty());
    if has(&[
        "rate limit exceeded",
        "rate_limit_exceeded",
        "rate limited",
        "resource_exhausted",
        "quota exceeded",
    ]) || (failed && has(&["rate limit", "rate_limit"]))
    {
        return Outcome::failed("rate_limited");
    }
    if has(&["bwrap:"]) {
        return Outcome::failed("sandbox_error");
    }
    let denied = has(&[
        "permission",
        "denied",
        "not allowed",
        "skipped",
        "requires approval",
        "not permitted",
    ]);
    let Some(env) = envelope else {
        return if denied {
            Outcome::failed("permission_denied")
        } else {
            Outcome::uncertain("invalid_response")
        };
    };
    match env.status.as_str() {
        "SUCCESS" if success && env.error.is_empty() => (),
        "WAITING" => return Outcome::failed("waiting"),
        "CANCELED" => return Outcome::stopped(Status::Cancelled, "cancelled"),
        "INTERRUPTED" | "RUNNING" => return Outcome::uncertain("interrupted"),
        _ if denied => return Outcome::failed("permission_denied"),
        _ if has(&["deadline exceeded", "timed out", "timeout"]) => {
            return Outcome::uncertain("timeout");
        }
        "ERROR" => return Outcome::failed("cli_error"),
        _ => return Outcome::uncertain("invalid_response"),
    }
    if env.response.trim().is_empty() && !denied {
        return Outcome::uncertain("empty_response");
    }
    Outcome {
        status: if denied {
            Status::Partial
        } else {
            Status::Completed
        },
        code: denied.then_some("permission_denied"),
        answer: Some(Answer {
            text: env.response,
            outputs: vec![],
        }),
    }
}

async fn invoke(mut cmd: Command, limit: u64, mut cancel: oneshot::Receiver<()>) -> Outcome {
    let deadline = Instant::now() + Duration::from_millis(limit);
    cmd.env_clear()
        .env("HOME", "/home/agy")
        .env("PATH", "/usr/bin:/bin")
        .env("LANG", "C.UTF-8")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .process_group(0)
        .kill_on_drop(true)
        .args(["-p", PROMPT, "--output-format", "json", "--print-timeout"])
        .arg(format!("{limit}ms"));
    if !matches!(cancel.try_recv(), Err(oneshot::error::TryRecvError::Empty)) {
        return Outcome::stopped(Status::Cancelled, "cancelled");
    }
    let Ok(mut child) = cmd.spawn() else {
        return Outcome::failed("spawn_error");
    };
    let pid = child.id().unwrap() as i32;
    let (tx, mut rx) = mpsc::channel(1);
    let mut stdout = tokio::spawn(drain(
        child.stdout.take().unwrap(),
        STREAM_LIMIT,
        tx.clone(),
    ));
    let mut stderr = tokio::spawn(drain(child.stderr.take().unwrap(), 64 * 1024, tx.clone()));
    let exit = tokio::select! {
        biased;
        _=&mut cancel=>Err(Outcome::stopped(Status::Cancelled,"cancelled")),
        _=tokio::time::sleep_until(deadline)=>Err(Outcome::uncertain("timeout")),
        _=rx.recv()=>Err(Outcome::uncertain("output_limit")),
        res=child.wait()=>res.map_err(|_|Outcome::uncertain("wait_failed")),
    };
    if !stop_group(&mut child, pid, exit.is_err()).await {
        stdout.abort();
        stderr.abort();
        return Outcome::uncertain("cleanup_unverified");
    }
    let result = timeout(Duration::from_secs(1), async {
        tokio::join!(&mut stdout, &mut stderr)
    })
    .await;
    if result.is_err() {
        stdout.abort();
        stderr.abort();
        return Outcome::uncertain("cleanup_unverified");
    }
    let status = match exit {
        Ok(v) => v,
        Err(e) => return e,
    };
    match result {
        Ok((Ok(Ok(out)), Ok(Ok(err)))) => report(status.success(), &out, &err),
        _ => Outcome::uncertain("output_limit"),
    }
}

pub async fn execute(
    config: &Config,
    work: PathBuf,
    task: Create,
    launch_deadline: u64,
    cancel: oneshot::Receiver<()>,
) -> Outcome {
    let dir = work.clone();
    let Ok(Ok(task)) =
        tokio::task::spawn_blocking(move || files::checked_inputs(&dir, &task).map(|_| task)).await
    else {
        return Outcome::failed("input_changed");
    };
    if now() >= launch_deadline.min(task.expires_at_ms) {
        return Outcome::stopped(Status::Expired, "grant_expired");
    }
    let cmd = sandbox(config, &work);
    #[cfg(test)]
    let cmd = if config.direct_fixture {
        let mut mock = Command::new(&config.cli);
        mock.current_dir(&work);
        mock
    } else {
        cmd
    };
    let mut outcome = invoke(cmd, task.timeout_ms, cancel).await;
    if let Some(answer) = &mut outcome.answer {
        let expected = task.outputs.len();
        let Ok(Ok(parts)) =
            tokio::task::spawn_blocking(move || files::outputs(&work, &task.outputs)).await
        else {
            return Outcome::uncertain("invalid_output");
        };
        if parts.len() != expected {
            outcome.status = Status::Partial;
            outcome.code.get_or_insert("missing_output");
        }
        answer.outputs = parts;
    }
    outcome
}
