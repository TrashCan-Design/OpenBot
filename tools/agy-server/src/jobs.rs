use crate::{Config, files, runner, wire::*};
use axum::extract::Multipart;
use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};
use tokio::sync::{Mutex, Semaphore, oneshot};

struct PendingUpload {
    record: Record,
    cancel: oneshot::Sender<()>,
}

#[derive(Default)]
struct Slot {
    upload: Option<PendingUpload>,
    current: Option<String>,
    cancel: Option<oneshot::Sender<()>>,
    closed: bool,
}

impl Slot {
    fn publish(&mut self, staging: &Path, dir: &Path, r: &Record) -> io::Result<()> {
        save(staging, r)?;
        fs::rename(staging, dir)?;
        if r.status == Status::Staged {
            self.current = Some(r.job_id.clone());
        }
        fs::File::open(dir.parent().unwrap())?.sync_all()
    }

    fn signal_stop(&mut self) {
        if let Some(stop) = self.cancel.take() {
            let _ = stop.send(());
        }
    }
}

#[derive(Clone)]
pub struct Service {
    pub config: Arc<Config>,
    pub requests: Arc<Semaphore>,
    worker: Arc<Semaphore>,
    uploads: Arc<Semaphore>,
    slot: Arc<Mutex<Slot>>,
}

const REPLAY_DAYS: u64 = 7;

fn load(dir: &Path) -> io::Result<Record> {
    let record: Record = serde_json::from_reader(fs::File::open(dir.join("record.json"))?)?;
    if dir.file_name().and_then(|s| s.to_str()) != Some(record.job_id.as_str())
        || record.version != VERSION
    {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(record)
}
fn save(dir: &Path, r: &Record) -> io::Result<()> {
    files::atomic(&dir.join("record.json"), r)
}

impl Service {
    pub fn start(config: Config) -> io::Result<Self> {
        let jobs = config.state.join("jobs");
        let uploads = config.state.join("uploads");
        let marker = config.state.join("format.json");
        if !marker.try_exists()? {
            if jobs.try_exists()? || uploads.try_exists()? {
                return Err(io::Error::other("unexpected service state"));
            }
            files::atomic(&marker, &VERSION)?;
        }
        if serde_json::from_reader::<_, u8>(fs::File::open(marker)?)? != VERSION {
            return Err(io::Error::other("unknown storage format"));
        }
        for dir in [&jobs, &uploads] {
            if !dir.try_exists()? {
                fs::create_dir(dir)?;
            }
            if !dir.symlink_metadata()?.is_dir() {
                return Err(io::ErrorKind::InvalidData.into());
            }
        }
        for entry in fs::read_dir(&uploads)? {
            let entry = entry?;
            if entry.file_type()?.is_dir()
                && entry
                    .file_name()
                    .as_encoded_bytes()
                    .starts_with(b"staging-")
            {
                fs::remove_dir_all(entry.path())?;
            }
        }
        let mut slot = Slot::default();
        for entry in fs::read_dir(&jobs)? {
            Self::inspect_job(&config.state, &mut slot, entry?, true)?;
        }
        Ok(Self {
            config: Arc::new(config),
            slot: Arc::new(Mutex::new(slot)),
            requests: Arc::new(Semaphore::new(8)),
            worker: Arc::new(Semaphore::new(1)),
            uploads: Arc::new(Semaphore::new(1)),
        })
    }

    fn path(&self, id: &str) -> Api<PathBuf> {
        if !identifier(id, 80) {
            return Err(INVALID);
        }
        Ok(self.config.state.join("jobs").join(id))
    }
    fn read(dir: &Path) -> Api<Record> {
        if !dir.try_exists()? {
            return Err(NOT_FOUND);
        }
        Ok(load(dir)?)
    }

    fn expire(dir: &Path, slot: &mut Slot, r: &mut Record) -> io::Result<()> {
        let t = now();
        if r.status == Status::Staged && t >= r.expires_at_ms {
            r.advance(Status::Expired, None);
            save(dir, r)?;
            if slot.current.as_ref() == Some(&r.job_id) {
                slot.current = None;
            }
            files::discard(dir)?;
        } else if r.result.is_some() && t >= r.updated_at_ms + r.retention_ms {
            r.result = None;
            r.revision += 1;
            save(dir, r)?;
            files::discard(dir)?;
        }
        Ok(())
    }

    fn inspect_job(
        state: &Path,
        slot: &mut Slot,
        entry: fs::DirEntry,
        startup: bool,
    ) -> io::Result<()> {
        let dir = entry.path();
        if !entry.file_type()?.is_dir() {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let mut r = load(&dir)?;
        Self::expire(&dir, slot, &mut r)?;
        if startup {
            for f in fs::read_dir(&dir)? {
                let f = f?;
                if f.file_type()?.is_file()
                    && f.file_name().as_encoded_bytes().starts_with(b".pending-")
                {
                    fs::remove_file(f.path())?;
                }
            }
            match r.status {
                Status::Staged => {
                    if slot.current.replace(r.job_id.clone()).is_some() {
                        return Err(io::ErrorKind::InvalidData.into());
                    }
                    r.challenge = Some(challenge()?);
                    r.revision += 1;
                    save(&dir, &r)?;
                }
                Status::Running | Status::Stopping => {
                    r.advance(Status::Uncertain, Some("worker_interrupted"));
                    save(&dir, &r)?;
                }
                _ => (),
            }
        }
        if matches!(
            r.code.as_deref(),
            Some("worker_interrupted" | "cleanup_unverified")
        ) {
            slot.closed = true;
            return Ok(());
        }
        if !matches!(
            r.status,
            Status::Staged | Status::Running | Status::Stopping
        ) {
            files::clear(&dir.join("work"))?;
            if r.result.is_some() {
                return Ok(());
            }
            files::discard(&dir)?;
            if now() > r.updated_at_ms.max(r.expires_at_ms) + REPLAY_DAYS * DAY {
                let expired = state
                    .join("uploads")
                    .join(format!("staging-expired-{}", r.job_id));
                fs::rename(dir, &expired)?;
                fs::File::open(state.join("jobs"))?.sync_all()?;
                fs::remove_dir_all(expired)?;
            }
        }
        Ok(())
    }

    pub async fn sweep(&self) -> io::Result<()> {
        let service = self.clone();
        tokio::task::spawn_blocking(move || {
            let state = &service.config.state;
            for entry in fs::read_dir(state.join("jobs"))? {
                let entry = entry?;
                let mut slot = service.slot.blocking_lock();
                Self::inspect_job(state, &mut slot, entry, false)?;
            }
            Ok(())
        })
        .await?
    }

    pub async fn get(&self, id: &str) -> Api<Record> {
        let dir = self.path(id)?;
        let mut slot = self.slot.lock().await;
        let mut record = Self::read(&dir)?;
        Self::expire(&dir, &mut slot, &mut record)?;
        Ok(record)
    }

    fn staging(&self) -> io::Result<tempfile::TempDir> {
        tempfile::Builder::new()
            .prefix("staging-")
            .tempdir_in(self.config.state.join("uploads"))
    }

    pub async fn create(&self, task: Create, upload: Option<Multipart>) -> Api<Record> {
        files::validate(&task)?;
        let dir = self.path(&task.job_id)?;
        let _upload = self.uploads.try_acquire().map_err(|_| BUSY)?;
        let (cancel, mut cancelled) = oneshot::channel();
        {
            let mut slot = self.slot.lock().await;
            if dir.try_exists()? {
                let mut r = load(&dir)?;
                if r.digest != digest(&task) {
                    return Err(CONFLICT);
                }
                Self::expire(&dir, &mut slot, &mut r)?;
                return Ok(r);
            }
            if slot.closed || slot.cancel.is_some() {
                return Err(BUSY);
            }
            if let Some(id) = &slot.current {
                let occupied = self.path(id)?;
                let mut record = load(&occupied)?;
                Self::expire(&occupied, &mut slot, &mut record)?;
                if slot.current.is_some() {
                    return Err(BUSY);
                }
            }
            if task.expires_at_ms <= now() || task.expires_at_ms > now() + 7 * DAY {
                return Err(INVALID);
            }
            slot.upload = Some(PendingUpload {
                record: Record::staged(&task)?,
                cancel,
            });
        }
        let staging = self.staging()?;
        let received = tokio::select! {
            _ = &mut cancelled => Err(BUSY),
            result = tokio::time::timeout(
                Duration::from_secs(300),
                files::receive(staging.path(), &task, upload),
            ) => result.unwrap_or(Err(INVALID)),
        };
        let mut slot = self.slot.lock().await;
        if slot.closed || slot.current.is_some() {
            return Err(BUSY);
        }
        let Some(pending) = slot.upload.take() else {
            return Self::read(&dir);
        };
        received?;
        if now() >= task.expires_at_ms {
            return Err(CONFLICT);
        }
        let r = pending.record;
        slot.publish(staging.path(), &dir, &r)?;
        Ok(r)
    }

    pub async fn launch(&self, op: Launch) -> Api<Record> {
        if op.version != VERSION {
            return Err(INVALID);
        }
        let dir = self.path(&op.job_id)?;
        let mut slot = self.slot.lock().await;
        let mut r = Self::read(&dir)?;
        Self::expire(&dir, &mut slot, &mut r)?;
        if r.digest != op.digest || r.generation != op.generation {
            return Err(CONFLICT);
        }
        if r.status != Status::Staged {
            return Ok(r);
        }
        if slot.closed || slot.current.as_ref() != Some(&op.job_id) {
            return Err(BUSY);
        }
        if op.expires_at_ms <= now()
            || op.expires_at_ms > now() + 30_000
            || r.challenge.as_ref() != Some(&op.challenge)
        {
            return Err(CONFLICT);
        }
        let permit = self.worker.clone().try_acquire_owned().map_err(|_| BUSY)?;
        let work = dir.join("work");
        let task: Create = serde_json::from_reader(fs::File::open(work.join("brief.json"))?)
            .map_err(|_| CONFLICT)?;
        if digest(&task) != r.digest {
            return Err(CONFLICT);
        }
        let (send, recv) = oneshot::channel();
        r.advance(Status::Running, None);
        save(&dir, &r)?;
        slot.cancel = Some(send);
        let service = self.clone();
        tokio::spawn(async move {
            let result = runner::execute(&service.config, work, task, op.expires_at_ms, recv).await;
            let mut slot = service.slot.lock().await;
            if service.finish(&dir, &mut slot, result).is_err() {
                slot.closed = true;
                eprintln!("failed to persist worker outcome");
            }
            drop(permit);
        });
        Ok(r)
    }

    fn finish(&self, dir: &Path, slot: &mut Slot, outcome: runner::Outcome) -> io::Result<()> {
        let mut r = load(dir)?;
        let cleanup_verified = outcome.code != Some("cleanup_unverified");
        if !cleanup_verified {
            slot.closed = true;
        }
        r.advance(outcome.status, outcome.code);
        r.usage = outcome.usage;
        r.result = outcome.answer;
        r.result_digest = r.result.as_ref().map(digest);
        save(dir, &r)?;
        slot.cancel = None;
        slot.current = None;
        if cleanup_verified {
            if r.result.is_some() {
                files::clear(&dir.join("work"))?;
            } else {
                files::discard(dir)?;
            }
        }
        Ok(())
    }

    pub async fn withdraw(&self, op: Withdraw) -> Api<Record> {
        let dir = self.path(&op.job_id)?;
        let mut slot = self.slot.lock().await;
        let t = now();
        if op.version != VERSION
            || !(1..=9_007_199_254_740_991).contains(&op.generation)
            || op.digest.len() != 64
            || !op
                .digest
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            || op.expires_at_ms > t + 7 * DAY
        {
            return Err(INVALID);
        }
        let matches = |r: &Record| {
            r.generation == op.generation
                && r.digest == op.digest
                && r.expires_at_ms == op.expires_at_ms
        };
        if dir.try_exists()? {
            let mut r = load(&dir)?;
            if !matches(&r) {
                return Err(CONFLICT);
            }
            match r.status {
                Status::Cancelled | Status::Expired => return Ok(r),
                Status::Staged => {
                    r.advance(Status::Cancelled, None);
                    save(&dir, &r)?;
                    slot.current = None;
                    files::discard(&dir)?;
                    return Ok(r);
                }
                _ => return Err(CONFLICT),
            }
        }
        if op.expires_at_ms.saturating_add(REPLAY_DAYS * DAY) <= t {
            return Err(CONFLICT);
        }
        if let Some(pending) = slot
            .upload
            .as_ref()
            .filter(|u| u.record.job_id == op.job_id)
            && !matches(&pending.record)
        {
            return Err(CONFLICT);
        }
        // A delayed create must see the cancellation even if its manifest hasn't arrived yet.
        let r = Record {
            version: VERSION,
            job_id: op.job_id,
            generation: op.generation,
            digest: op.digest,
            revision: 2,
            status: Status::Cancelled,
            created_at_ms: t,
            updated_at_ms: t,
            expires_at_ms: op.expires_at_ms,
            retention_ms: DAY,
            challenge: None,
            code: None,
            result: None,
            result_digest: None,
            acknowledged: false,
            usage: None,
            reconciled: false,
        };
        slot.publish(self.staging()?.path(), &dir, &r)?;
        if let Some(upload) = slot.upload.take_if(|u| u.record.job_id == r.job_id) {
            let _ = upload.cancel.send(());
        }
        Ok(r)
    }

    pub async fn cancel(&self, id: &str) -> Api<Record> {
        let dir = self.path(id)?;
        let mut slot = self.slot.lock().await;
        if let Some(pending) = slot
            .upload
            .take_if(|u| u.record.job_id == id && !u.cancel.is_closed())
        {
            let _ = pending.cancel.send(());
            let mut r = pending.record;
            r.advance(Status::Cancelled, None);
            slot.publish(self.staging()?.path(), &dir, &r)?;
            return Ok(r);
        }
        if slot.current.as_deref() == Some(id) {
            slot.signal_stop();
        }
        let mut r = Self::read(&dir)?;
        Self::expire(&dir, &mut slot, &mut r)?;
        match r.status {
            Status::Staged => {
                r.advance(Status::Cancelled, None);
                save(&dir, &r)?;
                slot.current = None;
                files::discard(&dir)?;
            }
            Status::Running => {
                r.advance(Status::Stopping, None);
                save(&dir, &r)?;
            }
            _ => (),
        }
        Ok(r)
    }

    pub async fn ack(&self, op: Ack) -> Api<Record> {
        if op.version != VERSION {
            return Err(INVALID);
        }
        let dir = self.path(&op.job_id)?;
        let mut slot = self.slot.lock().await;
        let mut r = Self::read(&dir)?;
        Self::expire(&dir, &mut slot, &mut r)?;
        if r.reconciled
            || r.result_digest.as_ref() != Some(&op.result_digest)
            || op.revision != r.revision - u64::from(r.acknowledged)
        {
            return Err(CONFLICT);
        }
        if !r.acknowledged {
            if r.result.take().is_none() {
                return Err(CONFLICT);
            }
            r.acknowledged = true;
            r.revision += 1;
            save(&dir, &r)?;
        }
        files::discard(&dir)?;
        Ok(r)
    }

    pub async fn reconcile(&self, op: Reconcile) -> Api<Record> {
        if op.version != VERSION {
            return Err(INVALID);
        }
        let dir = self.path(&op.job_id)?;
        let _slot = self.slot.lock().await;
        let mut r = Self::read(&dir)?;
        if !matches!(r.status, Status::Completed | Status::Partial)
            || r.status != op.status
            || r.generation != op.generation
            || r.digest != op.digest
            || r.result_digest.as_ref() != Some(&op.result_digest)
            || r.result.is_some()
            || r.updated_at_ms.saturating_add(r.retention_ms) > now()
            || r.acknowledged != r.reconciled
            || r.revision.checked_sub(u64::from(r.reconciled)) != Some(op.revision)
        {
            return Err(CONFLICT);
        }
        files::discard(&dir)?;
        if !r.reconciled {
            r.acknowledged = true;
            r.reconciled = true;
            r.revision = r.revision.checked_add(1).ok_or(CONFLICT)?;
            save(&dir, &r)?;
        }
        Ok(r)
    }

    pub async fn confirm_stopped(&self, id: &str) -> Api<()> {
        let dir = self.path(id)?;
        let _slot = self.slot.lock().await;
        let mut r = Self::read(&dir)?;
        if r.status != Status::Uncertain
            || !matches!(
                r.code.as_deref(),
                Some("worker_interrupted" | "cleanup_unverified")
            )
        {
            return Err(CONFLICT);
        }
        r.advance(Status::Uncertain, Some("stop_confirmed"));
        save(&dir, &r)?;
        files::discard(&dir)?;
        Ok(())
    }

    pub async fn stop(&self) {
        let mut slot = self.slot.lock().await;
        slot.closed = true;
        slot.upload = None;
        slot.signal_stop();
    }
    pub async fn drained(&self) {
        let _ = self.worker.acquire().await;
    }
}
