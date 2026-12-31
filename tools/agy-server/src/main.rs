mod files;
mod http;
mod jobs;
mod runner;
mod wire;

#[cfg(test)]
mod tests;

use std::{
    env, fs, io,
    net::{IpAddr, SocketAddr},
    os::{
        fd::AsRawFd,
        unix::fs::{MetadataExt, OpenOptionsExt},
    },
    path::{Path, PathBuf},
};
use tokio::{
    net::TcpSocket,
    signal::unix::{SignalKind, signal},
};

struct Config {
    bind: SocketAddr,
    peer: IpAddr,
    token: String,
    state: PathBuf,
    home: PathBuf,
    cli: PathBuf,
    #[cfg(test)]
    direct_fixture: bool,
}

fn tailnet(addr: IpAddr) -> bool {
    match addr {
        IpAddr::V4(a) => a.octets()[0] == 100 && (64..=127).contains(&a.octets()[1]),
        IpAddr::V6(a) => a.segments()[..3] == [0xfd7a, 0x115c, 0xa1e0],
    }
}

fn absolute(name: &str) -> io::Result<PathBuf> {
    let path = PathBuf::from(env::var_os(name).ok_or_else(|| io::Error::other(name.to_owned()))?);
    if !path.is_absolute() || fs::canonicalize(&path)? != path {
        return Err(io::Error::other("expected a canonical absolute path"));
    }
    Ok(path)
}

fn private(path: &Path, dir: bool) -> io::Result<()> {
    let m = path.symlink_metadata()?;
    if (if dir {
        !m.is_dir()
    } else {
        !m.is_file() || m.nlink() != 1
    }) || m.uid() != unsafe { libc::geteuid() }
        || m.mode() & 0o077 != 0
    {
        return Err(io::Error::other(
            "expected a private, service-owned directory or file",
        ));
    }
    Ok(())
}

impl Config {
    fn read() -> Result<Self, Box<dyn std::error::Error>> {
        let bind: SocketAddr = env::var("AGY_BIND")?.parse()?;
        let peer: IpAddr = env::var("AGY_PEER_IP")?.parse()?;
        if !tailnet(bind.ip())
            || !tailnet(peer)
            || bind.port() == 0
            || peer == bind.ip()
            || peer.is_ipv4() != bind.is_ipv4()
        {
            return Err("expected two distinct Tailscale addresses and a fixed port".into());
        }
        let state = absolute("AGY_STATE_DIR")?;
        let home = absolute("AGY_HOME")?;
        let cli = absolute("AGY_CLI")?;
        let key = absolute("AGY_TOKEN_FILE")?;
        for dir in [&state, &home] {
            private(dir, true)?;
        }
        private(&key, false)?;
        let sandbox = fs::metadata("/usr/bin/bwrap")?;
        if unsafe { libc::geteuid() } == 0 || sandbox.uid() != 0 || sandbox.mode() & 0o6022 != 0 {
            return Err(
                "requires an unprivileged service and a non-setuid system bubblewrap".into(),
            );
        }
        if state.starts_with(&home)
            || home.starts_with(&state)
            || cli.starts_with(&state)
            || cli.starts_with(&home)
            || !cli.is_file()
            || key == cli
            || key.starts_with(&home)
            || key.starts_with(&state)
            || state.starts_with("/usr")
            || state.starts_with("/etc")
            || key.starts_with("/usr")
            || key.starts_with("/etc/ssl")
            || key.metadata()?.len() > 130
        {
            return Err(
                "isolate the service credential, state, CLI executable and login home".into(),
            );
        }
        let token = fs::read_to_string(key)?
            .trim_end_matches(['\n', '\r'])
            .to_owned();
        if !(32..=128).contains(&token.len()) || !wire::identifier(&token, 128) {
            return Err("invalid private credential".into());
        }
        Ok(Self {
            bind,
            peer,
            token,
            state,
            home,
            cli,
            #[cfg(test)]
            direct_fixture: false,
        })
    }
}

fn listener_socket(addr: SocketAddr) -> io::Result<TcpSocket> {
    let socket = if addr.is_ipv4() {
        TcpSocket::new_v4()?
    } else {
        TcpSocket::new_v6()?
    };
    socket.set_reuseaddr(true)?;
    Ok(socket)
}

#[tokio::main(worker_threads = 2)]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let confirm = match env::args().skip(1).collect::<Vec<_>>().as_slice() {
        [arg] if arg == "--version" => {
            println!("agy-server {}", env!("CARGO_PKG_VERSION"));
            return Ok(());
        }
        [arg] if arg == "--protocol-version" => {
            println!("{}", wire::VERSION);
            return Ok(());
        }
        [] => None,
        [arg, id] if arg == "--confirm-stopped" && wire::identifier(id, 80) => Some(id.clone()),
        _ => {
            return Err(
                "usage: agy-server [--version | --protocol-version | --confirm-stopped JOB_ID]"
                    .into(),
            );
        }
    };
    unsafe {
        libc::umask(0o077);
    }
    let config = Config::read()?;
    let lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .custom_flags(libc::O_NOFOLLOW)
        .open(config.state.join("service.lock"))?;
    lock.try_lock()?;
    if let Some(id) = confirm {
        jobs::Service::start(config)?
            .confirm_stopped(&id)
            .await
            .map_err(|_| "no unresolved worker with that id")?;
        return Ok(());
    }
    let socket = listener_socket(config.bind)?;
    // A CGNAT address alone does not establish that the packet arrived over Tailscale.
    let interface = c"tailscale0";
    if unsafe {
        libc::setsockopt(
            socket.as_raw_fd(),
            libc::SOL_SOCKET,
            libc::SO_BINDTODEVICE,
            interface.as_ptr().cast(),
            interface.to_bytes_with_nul().len() as libc::socklen_t,
        )
    } != 0
    {
        return Err(io::Error::last_os_error().into());
    }
    socket.bind(config.bind)?;
    let app = jobs::Service::start(config)?;
    let worker = app.clone();
    let mut stop = signal(SignalKind::terminate())?;
    let mut interrupt = signal(SignalKind::interrupt())?;
    let sweep = app.clone();
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(30)).await;
            if sweep.sweep().await.is_err() {
                eprintln!("job storage needs attention");
            }
        }
    });
    axum::serve(
        socket.listen(32)?,
        http::router(app.clone()).into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(async move {
        tokio::select! {_=stop.recv()=>(),_=interrupt.recv()=>()}
        worker.stop().await;
    })
    .await?;
    app.drained().await;
    Ok(())
}
