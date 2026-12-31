use crate::wire::*;
use axum::extract::Multipart;
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs::{self, File},
    io::{self, Read, Write},
    os::{
        fd::AsRawFd,
        unix::fs::{MetadataExt, OpenOptionsExt},
    },
    path::{Path, PathBuf},
};
use tokio::io::AsyncWriteExt;

const MAX_PART: u64 = 100 * 1024 * 1024;
pub const MAX_UPLOAD: usize = 256 * 1024 * 1024;
const COUNT: usize = 512;

fn relative(path: &str) -> bool {
    path.len() <= 1024
        && !path.contains(['\\', ':'])
        && !path.chars().any(char::is_control)
        && path
            .split('/')
            .all(|p| !matches!(p, "" | "." | "..") && p.len() <= 255)
}
fn unique_paths<'a>(paths: impl Iterator<Item = &'a str>) -> bool {
    let mut paths = paths.collect::<Vec<_>>();
    paths.sort_unstable();
    let mut seen = HashSet::new();
    for path in paths {
        if !relative(path)
            || path
                .match_indices('/')
                .any(|(n, _)| seen.contains(&path[..n]))
            || !seen.insert(path)
        {
            return false;
        }
    }
    true
}
pub fn validate(task: &Create) -> Api<()> {
    if task.version != VERSION
        || !identifier(&task.job_id, 80)
        || !(1..=9_007_199_254_740_991).contains(&task.generation)
        || task.instructions.trim().is_empty()
        || task.instructions.len() > 64 * 1024
        || !(1..=4 * HOUR).contains(&task.timeout_ms)
        || !(1..=DAY).contains(&task.retention_ms)
        || task.inputs.len() + task.outputs.len() > COUNT
        || !unique_paths(task.inputs.iter().map(|p| p.path.as_str()))
        || !unique_paths(task.outputs.iter().map(|p| p.path.as_str()))
    {
        return Err(INVALID);
    }
    let mut ids = HashSet::new();
    for id in task
        .inputs
        .iter()
        .map(|p| &p.id)
        .chain(task.outputs.iter().map(|p| &p.id))
    {
        if !identifier(id, 80) || id == "manifest" || !ids.insert(id) {
            return Err(INVALID);
        }
    }
    for item in &task.inputs {
        if item.size > MAX_PART
            || item.sha256.len() != 64
            || !item
                .sha256
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        {
            return Err(INVALID);
        }
    }
    if task.inputs.iter().map(|p| p.size).sum::<u64>() > MAX_UPLOAD as u64 {
        return Err(INVALID);
    }
    Ok(())
}

pub fn atomic(path: &Path, value: &impl serde::Serialize) -> io::Result<()> {
    let dir = path.parent().unwrap();
    let mut f = tempfile::Builder::new()
        .prefix(".pending-")
        .tempfile_in(dir)?;
    f.write_all(&serde_json::to_vec(value)?)?;
    f.as_file().sync_all()?;
    f.persist(path)?;
    File::open(dir)?.sync_all()
}

pub async fn receive(dir: &Path, task: &Create, mut upload: Option<Multipart>) -> Api<()> {
    let disk = File::open(dir)?;
    let mut stat = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    if unsafe { libc::fstatvfs(disk.as_raw_fd(), stat.as_mut_ptr()) } != 0 {
        return Err(io::Error::last_os_error().into());
    }
    let stat = unsafe { stat.assume_init() };
    let needed =
        task.inputs.iter().map(|p| p.size).sum::<u64>() + MAX_UPLOAD as u64 + 32 * 1024 * 1024;
    if stat.f_bavail.saturating_mul(stat.f_frsize) < needed {
        return Err(Error(
            axum::http::StatusCode::INSUFFICIENT_STORAGE,
            "disk_full",
        ));
    }
    let work = dir.join("work");
    let inputs = work.join("inputs");
    fs::create_dir_all(&inputs)?;
    fs::create_dir(work.join("outputs"))?;
    atomic(&work.join("brief.json"), task)?;
    for item in &task.inputs {
        let mut field = upload
            .as_mut()
            .ok_or(INVALID)?
            .next_field()
            .await
            .map_err(|_| INVALID)?
            .ok_or(INVALID)?;
        if field.name() != Some(item.id.as_str()) {
            return Err(INVALID);
        }
        let path = inputs.join(&item.path);
        tokio::fs::create_dir_all(path.parent().unwrap()).await?;
        let mut f = tokio::fs::File::create_new(path).await?;
        let mut size = 0;
        let mut hash = Sha256::new();
        while let Some(chunk) = field.chunk().await.map_err(|_| INVALID)? {
            size += chunk.len() as u64;
            if size > item.size {
                return Err(INVALID);
            }
            hash.update(&chunk);
            f.write_all(&chunk).await?;
        }
        if size != item.size || format!("{:x}", hash.finalize()) != item.sha256 {
            return Err(INVALID);
        }
        f.flush().await?;
        f.sync_all().await?;
        File::open(inputs.join(&item.path).parent().unwrap())?.sync_all()?;
    }
    if let Some(mut upload) = upload
        && upload.next_field().await.map_err(|_| INVALID)?.is_some()
    {
        return Err(INVALID);
    }
    Ok(())
}

fn safe_file(root: &Path, relative: &str) -> io::Result<File> {
    let mut path = PathBuf::from(root);
    for part in relative.split('/') {
        path.push(part);
        if path.symlink_metadata()?.file_type().is_symlink() {
            return Err(io::ErrorKind::InvalidData.into());
        }
    }
    let f = File::options()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    let m = f.metadata()?;
    if !m.is_file() || m.nlink() != 1 || m.len() > MAX_PART {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(f)
}
fn inspect(root: &Path, output: &Output) -> io::Result<Part> {
    let mut file = safe_file(root, &output.path)?;
    let mut hash = Sha256::new();
    let size = io::copy(&mut file, &mut hash)?;
    Ok(Part {
        id: output.id.clone(),
        path: output.path.clone(),
        size,
        sha256: format!("{:x}", hash.finalize()),
    })
}
pub fn checked_inputs(work: &Path, task: &Create) -> io::Result<Vec<serde_json::Value>> {
    let mut budget = 64 * 1024;
    let mut inputs = Vec::new();
    for p in &task.inputs {
        let mut file = safe_file(&work.join("inputs"), &p.path)?;
        let mut entry = serde_json::json!({"path":format!("/work/inputs/{}",p.path)});
        let mut hash = Sha256::new();
        let question = p.id == "question" && p.path == "question.txt" && p.size <= 8 * 1024;
        let size = if question || p.size <= budget {
            let mut bytes = Vec::new();
            let size = file.take(p.size + 1).read_to_end(&mut bytes)? as u64;
            hash.update(&bytes);
            if let Ok(text) = String::from_utf8(bytes)
                && !text.contains('\0')
            {
                if !question {
                    budget -= p.size;
                }
                entry["text"] = text.into();
            }
            size
        } else {
            io::copy(&mut file, &mut hash)?
        };
        if size != p.size || format!("{:x}", hash.finalize()) != p.sha256 {
            return Err(io::ErrorKind::InvalidData.into());
        }
        inputs.push(entry);
    }
    Ok(inputs)
}
pub fn outputs(work: &Path, requested: &[Output]) -> io::Result<Vec<Part>> {
    let mut total = 0;
    let mut found = Vec::new();
    let parts = work.parent().unwrap().join("parts");
    fs::create_dir(&parts)?;
    for output in requested {
        match inspect(&work.join("outputs"), output) {
            Ok(p) if p.size == 0 => continue,
            Ok(p) => {
                total += p.size;
                if total > MAX_UPLOAD as u64 {
                    return Err(io::ErrorKind::InvalidData.into());
                }
                let src = work.join("outputs").join(&p.path);
                File::open(&src)?.sync_all()?;
                fs::rename(src, parts.join(&p.id))?;
                found.push(p)
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => (),
            Err(e) => return Err(e),
        }
    }
    File::open(parts)?.sync_all()?;
    Ok(found)
}
pub fn download(dir: &Path, part: &Part) -> Api<File> {
    if !identifier(&part.id, 80) {
        return Err(INVALID);
    }
    let file = safe_file(&dir.join("parts"), &part.id)?;
    if file.metadata()?.len() != part.size {
        return Err(CONFLICT);
    }
    Ok(file)
}
pub fn discard(dir: &Path) -> io::Result<()> {
    clear(&dir.join("work"))?;
    clear(&dir.join("parts"))
}
pub fn clear(dir: &Path) -> io::Result<()> {
    match fs::remove_dir_all(dir) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        other => other,
    }
}
