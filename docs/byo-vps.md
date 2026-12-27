# Bring Your Own VPS

Use a Linux server with Docker as a computer for your bots. OpenBot runs
the agent on the machine hosting the OpenBot server and connects to the
desktop over SSH. To run the agents around the clock on a separate
machine, see [self-hosting](self-hosting.md) and the [deployment roles](../long.txt).

## Choose a desktop

Choose **Self-hosted VPS** in the Computer panel. Open **Advanced** to
inspect or change the desktop mode.

- **Shared VPS Desktop** gives bots in this installation a single desktop
  on the default SSH host. The panel selects this on the first switch to
  VPS if the bot has neither a prior VPS backend nor a saved mode.
- **Per-Bot VPS** gives each bot a separate container. OpenBot preserves
  this choice, including older VPS configurations without a mode. A bot
  can use its own SSH alias in this mode.

In dual-engine mode an assigned native browser profile can own a separate
desktop and control key. Bots assigned to that profile may use the same guest.
Check the effective target before taking action.

**Self-hosted VPS** can provision or start the selected computer. **Auto** normally
reuses a ready computer. The optional **Start VPS automatically** setting
allows Auto to prepare or wake it. Scheduled work that needs a VPS must
respect the selected destination even if the host cannot be reached.

The Computer panel shows a preview. **Take control** opens the interactive
viewer for an authorized session. A paired client also needs permission to
access the desktop. The host uses private SSH transport and a loopback
viewer endpoint. Leave Docker and VNC ports unpublished.

## Prerequisites

- **Locally:** a `docker` CLI, version 18.09 or newer (that is when `docker -H ssh://` shipped). The Docker
  daemon does not need to run locally — only the CLI is used.
- **On the VPS:** a running Docker daemon (`dockerd`) on x86_64 Linux.
- **The SSH user** must be in the `docker` group on the VPS, so `docker info` works without sudo.

Be clear-eyed about that last point: membership in the `docker` group is root-equivalent on that machine.
Anyone who can talk to the daemon can mount the host filesystem into a container. Using this feature means
trusting the VPS — and whoever else can reach its Docker daemon — completely. Give bots a dedicated server,
not one that also holds things you would not hand to the agent.

## The required SSH config alias

OpenBot connects only through a named alias in your `~/.ssh/config` — you type the alias into
Settings → API keys, nothing else. Every bot action becomes a `docker exec` over SSH, so the app
supplies connection sharing and fail-fast timeouts itself: it runs each VPS command through its own
`ssh_config` (under `~/.openbot/ssh/`) that includes your file first and fills in `ControlMaster`,
`ControlPersist`, keepalives and a connect timeout wherever your alias leaves them unset. Anything your
alias sets wins. Startup, previews, bot tools and their connection probes use the same settings.
For long data-directory paths, the app keeps its control socket in a private, user-owned directory
under `/tmp` to stay within OpenSSH's socket-path limit; the config stays in the app data directory.
Windows OpenSSH does not support connection sharing, so that platform keeps its normal SSH setup.
The block below is still the recommended shape, and it is what your own `ssh` uses outside the app:

```
Host my-vps
  HostName 203.0.113.7
  User deploy
  IdentityFile ~/.ssh/id_ed25519
  ControlMaster auto
  ControlPath ~/.ssh/cm-%r@%h-%p
  ControlPersist 60m
  ServerAliveInterval 15
  ServerAliveCountMax 3
  ConnectTimeout 10
```

- `ControlMaster`/`ControlPath`/`ControlPersist` — every action is a docker-over-SSH exec; multiplexing turns
  per-command connects into milliseconds over one persistent connection.
- `ServerAliveInterval`/`ServerAliveCountMax`/`ConnectTimeout` — a dropped VPS must fail fast (under a
  minute, and ten seconds to connect), not hang a turn waiting on a dead TCP session.

### Choose and verify an alias

Configure the default VPS alias in Settings. A saved per-bot override
applies to that bot's provisioning, previews, viewer, tools and cleanup.
Shared mode always uses the installation default. The inventory includes
hosts with per-bot overrides.

Before changing an alias check which desktops it owns, including stopped
ones. Preserve the old host details until you can verify its inventory.
If an inspection fails, restore connectivity first. Never remove a container
by name to bypass an ownership or migration check.

**Host key first, by hand.** Connect once manually before pointing OpenBot at the alias:

```sh
ssh my-vps true
```

That puts the host key in `known_hosts` on your terms. The app never auto-accepts a host key — an alias whose
host is unknown simply fails until you have done this once.

## Security

- **No public ports.** The managed container is created with no published ports, and OpenBot refuses to
  use a container that publishes any — the check runs before every attach, not just at creation. Live view
  reaches the container's private bridge address through SSH and is loopback-only on your computer.
- **Firewall the VPS to SSH only**, ideally from your IP. Nothing OpenBot does needs any other inbound
  port open, so anything else open is pure attack surface.
- **SSH keeps the credentials.** OpenBot saves the host alias. The private key,
  passphrase and agent remain under SSH control. Protect the data directory,
  operational records and logs. Error messages can mention a host alias.

- The container itself runs hardened: capabilities dropped, private network/IPC/cgroup namespaces, no host
  mounts or devices, and no automatic removal. Ownership, pinned-image and isolation checks still apply
  when reusing a container; a container that fails them is refused, not repaired.

## Container lifecycle

The managed shared container belongs to the installation. Deleting one
member bot leaves it intact. A per-bot computer has its own target. OpenBot
checks identity and isolation before reuse.

New per-bot desktops use 4 GiB of RAM. Shared desktops can use 6 GiB when
Docker reports at least 7.5 GiB of host memory. Without that measurement or
headroom, a new shared desktop uses 4 GiB. OpenBot can raise a smaller shared
limit in place and preserves higher or unlimited limits. New desktop defaults
include 2 CPUs, 4,096 PIDs, 512 MiB of shared memory, no extra swap and the
`unless-stopped` restart policy. A previous 512 PID limit can be raised in
place. Existing restart policies determine what happens after a host reboot.

| Action | Effect |
| --- | --- |
| Provision | Build the pinned image if needed, create a missing container, start it and check readiness. |
| Start or Sleep | Wake or stop an existing container. Its writable files survive. |
| Reset desktop | After resolving active work, confirm a stop and restart of the same inspected shared container. Unsaved work can be lost. |
| Replace or remove | The writable layer, installed apps and in-container logins can be lost. Save important files outside the container and verify the exact target before confirming. |

For a blocked shared operation, open **Settings → Bot desktops**. Stop the
active turn first. Use **Reset desktop** for the current image. For an
outdated managed image, the recovery button says **Stop** and leaves the
container stopped. An image update that replaces the container requires
separate confirmation. Do not retry an uncertain desktop write.

A bot set to **Auto** is lifecycle-read-only by default. It attaches only when the container is already
running and verified. If no local fallback exists, the turn still runs, so work that needs no screen (a
teammate's write-up, a Chief's follow-up) is never stopped by a VPS it doesn't use, and the bot is told why the
VPS is unavailable and what to do about it, so it says so instead of claiming screen work. A scheduled run
fails and says why instead. Enable **Start VPS automatically** per bot to let Auto prepare or wake that bot's
managed container; the switch is deliberately off by default.

Each turn checks the container when it starts, because the computer tools connect into the running container
the moment the engine launches them. Turns that start together share one check instead of queueing one each.

## Several turns on Shared VPS Desktop

Threads can work concurrently. Desktop control is exclusive. A person can
request control, cancel a pending request or hand back. An admitted write
must settle before another writer acts. An interrupted active bot gets the
next bot slot, then the other bots continue in order. The next writer needs
a fresh observation. A saved preview grants no input authority.

If the interrupted turn ended, use **Resume interrupted task** while the
checkpoint is available. See [Shared VPS Desktop](verification/shared-vps-desktop.md)
for leases, idle return, verification and recovery.

## Troubleshooting

Normal screen refreshes should not abort new turns with “the VPS is being prepared.”
Turn setup waits for a pending preview, and overlapping preparation requests share the same operation.
Stop and Delete remain exclusive; they do not race a pending capture or silently recreate its container.
If a Docker-over-SSH command times out, the app cleans up that command's Docker/SSH processes before
releasing it. Retry is explicit: potentially mutating commands are never automatically replayed.

Work up the same path the app takes, cheapest signal first:

1. **The alias works by hand:** `ssh my-vps true` returns silently. A password prompt means the key/agent is
   not set up; a host-key prompt means the first manual connect has not happened yet.
2. **Docker over SSH reaches the daemon:** `docker -H ssh://my-vps info` prints server details. A permission
   error means the SSH user is not in the `docker` group.
3. **Provision:** choose **Self-hosted VPS** in the bot's Computer panel. The
   first provision pulls and builds the Cua image on the VPS, which can take minutes; later ones are fast.
4. **Read the status states.** The panel surfaces exactly what the server found, in check order: alias not
   configured → daemon unreachable → image missing → container missing / stopped → container unmanaged or
   unsafe (ports, mounts, hardening) → desktop not ready. Each message names the step to fix.
