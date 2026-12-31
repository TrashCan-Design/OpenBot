# Deploy OpenBot on a VPS

This guide keeps the OpenBot server, engines and schedules on an always-on
Linux host. For a computer that bots can operate over SSH, see [Bring your
own VPS](byo-vps.md). Adding that desktop leaves the server where it runs.

Choose one route to the server. Keep its port 8799 private in every case.

| Route | Requirements | Access |
| --- | --- | --- |
| A. SSH forwarding | Node 24+, pnpm and SSH | Local browser on a trusted workstation |
| B. Docker and Caddy | Domain, Docker Compose, ports 80 and 443 | Paired clients over HTTPS |
| C. Tailscale | Same checkout as A, plus Tailscale with HTTPS | Paired devices on your tailnet |

Whichever you pick, the login is the same: you **pair** each device once with a short code and it stays signed in. A session lasts 30 days; using it with half that or less left renews it to a full 30, up to 180 days from pairing (`OMB_SESSION_TTL_DAYS` and `OMB_SESSION_MAX_DAYS` change both numbers). There is no password.

## Hetzner launch check (2026-09-07)

This historical test used an earlier managed tunnel, Ubuntu 24.04, Node
24.20.0 and Codex 0.153.4 with a modified 0.1.60 package. It covered chat,
routines, a browser, reboot and a stopped backup. It does not verify these
0.1.159 deployment paths. The fork ships without a default account service.

## What runs on a server, and what does not

The server owns the web UI, conversations, routines, connected apps and
model processes. Install and sign in to the engines there. Desktop features
such as local screen control and dictation require the corresponding desktop
components. Check available CPU, disk and memory against the number of
concurrent engines, browser sessions and desktops.

## Before you start

For A and C, install Git, Node 24 or newer and the pnpm version pinned in
`package.json`. Use an unprivileged service account. These examples use
`maus` with home `/home/maus`. Use a separate administrator shell for OS
packages and systemd. Run these commands as the service user in its home.

```sh
git clone --branch release/0.1.159 https://github.com/TrashCan-Design/OpenBot.git
cd OpenBot
pnpm install --frozen-lockfile
pnpm exec vite build
pnpm openbot setup
```

Choose your provider and skip phone access for now. See [terminal
setup](cli-onboarding.md). Use the same service account and checkout for
later CLI commands. Path B builds the application inside Docker instead.

## Path A: SSH forwarding

On the server, start the application in the foreground.

```sh
pnpm openbot serve --no-pair
```

From your trusted workstation, forward a local port to the server and leave
the SSH connection open. Replace `my-server` with your verified SSH alias.

```sh
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:8799:127.0.0.1:8799 my-server
```

Use the local browser link from the pairing step below. Other local processes
on the workstation may also reach the owner-trusted port while forwarding is
active. Choose B or C for phones and routine remote access.

## Path B: your own domain, with Docker

One container for the server plus Caddy for HTTPS at `https://maus.example.com`.

Point the domain at this host. Install Docker with Compose, allow inbound
HTTP and HTTPS for Caddy, then build the fork from the selected checkout.

```sh
git clone --branch release/0.1.159 https://github.com/TrashCan-Design/OpenBot.git
cd OpenBot/deploy
cp .env.example .env
```

Set `DOMAIN` to your hostname and `ENGINES` to the space-separated CLI
packages you need. Leave the email allowlists empty for pairing codes.

```sh
docker compose up -d --build
docker compose ps
```

Check that `openbot` is healthy and Caddy is running. Verify HTTPS before
pairing. In the remaining steps, replace `pnpm openbot` with
`docker compose exec openbot node dist-server/openbot.js` from the deploy
directory. The `omb` service belongs to a separate fallback profile.

## Path C: only your Tailscale network

Connect the server and devices to your tailnet. Enable HTTPS certificates
in the Tailscale admin console and run this as the service user.

```sh
pnpm openbot serve --tailscale --no-pair
```

Check the printed MagicDNS address and restrict access with your tailnet policy.

## Give the bots a browser (optional)

The Docker image includes agent-browser and Chrome. On a source install,
`pnpm openbot browser install` sets up that path under the service identity.
Have an administrator install the required Linux libraries from a trusted
source. For Chrome sandbox errors see [Ubuntu setup](#ubuntu-2404-browser-sandbox).

Obscura requires its own verified executable and worker. The default Compose stack mounts
`deploy/browser` read-only and expects `obscura-0.2.8/obscura` inside it.
Check the selected engine and profile before relying on a browser task.
See [browser routing](verification/codex-browser-routing.md).

## Install and sign the engines in

For paths A and C,
install the engine you use in the service account, then sign it in. For example,
from the `maus` shell, for Claude:

```sh
npm install --global --prefix "$HOME/.local" @anthropic-ai/claude-code
export PATH="$HOME/.local/bin:$PATH"
claude
```

For Codex, use `@openai/codex` as the npm package and run `codex login --device-auth`
to sign in from a headless server. Complete the CLI's account flow in your browser. Repeat only for the
engines you use. For path B, run the installed CLI inside the container, for
example `docker compose exec openbot claude`.

Engine logins belong to the service user's home (for example `~/.codex` and
`~/.claude`), separately from OpenBot's `~/.openbot`. Keep that home when
restarting or upgrading. The systemd example below includes `~/.local/bin` in PATH.

## Pair your first device

Open another shell on the server using the same account and checkout.
For an owner device, use a label to bypass the interactive phone wizard.

```sh
pnpm openbot pair --label "My laptop"
```

For A, open the printed loopback link in the forwarded browser. For B or C,
check the HTTPS address before opening the link. On Electron use **Settings
→ Servers**. Mint a fresh invitation for each device. Codes are single-use
and expire in five minutes by default. Keep pairing output private.

Use `pnpm openbot pair --client --label "Phone"` for chat and approvals.
For the Android scanner, include `--phone android` and the verified HTTPS
origin via `--public-url`.
For guided phone pairing see [terminal setup](cli-onboarding.md#optional-phone-access).
These examples assume [owner loopback trust](self-hosting.md#loopback-trust-owner-or-service).

## Manage devices

Every paired device is a session:

```sh
pnpm openbot sessions              # id, device, scope, last seen, expires
pnpm openbot sessions revoke ID    # signs that device out and closes its stream at once
pnpm openbot status                # what the server says about itself
```

## Keep it running

For A and C, use systemd to run the same checkout. Check the absolute
Node path with `command -v node` and adjust the example if needed.

Stop the foreground server with Ctrl-C. Save the following unit in
`/etc/systemd/system/openbot.service` as an administrator. For C, append
`--tailscale` to the `ExecStart` line before enabling it.

```ini
# /etc/systemd/system/openbot.service
[Unit]
Description=OpenBot server
After=network-online.target

[Service]
User=maus
WorkingDirectory=/home/maus/OpenBot
Environment=HOME=/home/maus
Environment=PATH=/home/maus/.local/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=/usr/bin/node --experimental-strip-types server/openbot.ts serve --no-pair
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

```sh
sudo systemctl daemon-reload && sudo systemctl enable --now openbot
journalctl -u openbot -f
```

Path B uses Docker's `unless-stopped` restart policy.

## Update

Wait for active work to finish. Stop and [back up](#back-up) the server.
Select the intended fork commit and preserve any local changes. For A and C,
run `pnpm install --frozen-lockfile` and `pnpm exec vite build` as the service
user. Start the service only after both succeed. For B, rebuild from the
updated checkout with `docker compose up -d --build` in `deploy/`. Verify
the service identity, sessions, engines and schedules after restart.

## Back up

Stop the server before copying its SQLite database: Ctrl-C for a foreground
process, or `sudo systemctl stop openbot` from the administrator shell for
the service above. Stop any engine processes and managed desktops still writing
files you intend to back up.

For A and C, verify the active data path first. This example backs up a
default installation. Run it from the service account's home, outside the
checkout. Adjust the path for a legacy or custom data directory.

```sh
umask 077
backup_dir=$(mktemp -d "$HOME/openbot-backup.XXXXXX")
tar czf "$backup_dir/openbot-data.tgz" -C "$HOME" .openbot
```

A full backup also needs your engine credential/configuration paths, such as
`~/.codex`, `~/.claude` and `~/.claude.json`, and browser session state under
`~/.agent-browser` if used. Include the paths that exist for your installed CLIs,
any configured home/data-directory overrides, and workspaces outside the app
directory. These are not included in the command above.

For path B, the whole `/data` volume includes the container's CLI homes. From
`OpenBot/deploy`, stop the app before archiving; `deploy_data` is the default
volume name, so use your actual volume name if you changed the Compose project:

```sh
docker compose stop openbot
backup_dir=$(mktemp -d "$HOME/openbot-backup.XXXXXX")
docker run --rm -v deploy_data:/data:ro -v "$backup_dir":/b alpine sh -c 'umask 077; tar czf /b/openbot-data.tgz -C /data .'
```

Each command creates a fresh private folder in the current directory, so it
cannot overwrite an older archive with more permissive access. Keep the
archive inside that folder privately on another machine. Restore with the server stopped,
using the same paths and original ownership. After backup or restore, start the
service with `sudo systemctl start openbot`, or `docker compose start openbot`.

## The rules the setup relies on

Read this before putting anything else in front of the server.

- The server only ever listens on loopback (`127.0.0.1:8799`). Never publish that port yourself. The tunnel, Caddy and Tailscale each reach it from the same machine.
- HTTPS proxy requests need a paired session for protected routes. SSH forwarding can carry owner-trusted traffic, so restrict it to trusted machines. A proxy of your own (nginx, Traefik, Cloudflare Tunnel) must forward the real `Host` and add `X-Forwarded-For` and `X-Forwarded-Proto`, must not buffer the event stream, and must **not** rewrite `Host` to `127.0.0.1`.
- Pairing is the login. Want a second wall in front of it? Path B's `Caddyfile` has a commented `basic_auth` block for a shared password.
- The session cookie is marked `Secure`; do not serve this over plain HTTP on the public internet.
- Treat health, discovery and pairing pages as publicly reachable on an
  exposed HTTPS endpoint. Keep secrets out of those pages and proxy logs.

## Troubleshooting

**Path A cannot connect.** Check both the foreground server and the SSH
forward. If the local port is already in use, identify the listener before
pairing. Do not send the invitation to another instance.

**Path B: the page never loads or shows a certificate error.** Caddy could not get a certificate. Check that the name resolves to the server and that ports 80 and 443 are open; `docker compose logs caddy` shows the reason.

**"forbidden: pair this device to use the server remotely" / "this request came through a proxy".** Expected before pairing, and for tools that call the API without a session. Pair the device. Scripts send `Authorization: Bearer <token>` with the token from the pairing response instead of a cookie.

**Pairing code refused.** It expired (five minutes) or was used. Mint a new one. "Too many failed pairing attempts" means wait a minute.

**A bot says the engine is not signed in.** Sign that engine in again on the server.

**What does the server think it is?** `https://<address>/.well-known/openbot/environment` is public and shows its id, label, version and capabilities; `pnpm openbot status` prints the same on the server.

**Something else.** `journalctl -u openbot --since -10m` (or `docker compose logs --tail 100 openbot`) shows the server's startup lines. Redact secrets, pairing links and private identifiers before sharing any excerpt.

### Ubuntu 24.04 browser sandbox

If Chrome reports `No usable sandbox!` and `sudo journalctl -k --since -10m`
shows an AppArmor `DENIED` for `userns`, the browser download is installed but
Ubuntu is blocking its sandbox. [Chromium documents this restriction](https://chromium.googlesource.com/chromium/src/+/main/docs/security/apparmor-userns-restrictions.md).
Do not add `--no-sandbox` or disable `kernel.apparmor_restrict_unprivileged_userns` globally.

For paths A and C, an administrator can allow only a trusted, root-owned Chrome
copy. Find the service user's downloaded executable:

```sh
find /home/maus/.agent-browser/browsers -type f -name chrome -executable
```

Use its actual `chrome-VERSION` directory in every path below; `VERSION` is a
placeholder, not a fixed Chrome release. Copy the whole directory, including its
libraries, to a new location that the service user cannot modify:

```sh
sudo install -d -o root -g root -m 0755 /opt/openbot-browser
sudo cp -R /home/maus/.agent-browser/browsers/chrome-VERSION /opt/openbot-browser/
sudo chown -R root:root /opt/openbot-browser/chrome-VERSION
sudo chmod -R go-w /opt/openbot-browser/chrome-VERSION
```

Save this as the root-owned `/etc/apparmor.d/openbot-chrome`, replacing
`VERSION` with the same value. Keep the exact executable path: a wildcard under
the writable service home would also allow replacement executables.

```text
abi <abi/4.0>,
include <tunables/global>

profile openbot-chrome /opt/openbot-browser/chrome-VERSION/chrome flags=(unconfined) {
  userns,
}
```

Load the profile:

```sh
sudo apparmor_parser -r /etc/apparmor.d/openbot-chrome
```

Add the following line under `[Service]` in the systemd unit above, again using
the exact installed version, then run `sudo systemctl daemon-reload` and
`sudo systemctl restart openbot`:

```ini
Environment=AGENT_BROWSER_EXECUTABLE_PATH=/opt/openbot-browser/chrome-VERSION/chrome
```

For a foreground server, export `AGENT_BROWSER_EXECUTABLE_PATH` to that same
path in the `maus` shell before starting `serve`. After a Chrome update, copy the
new version and update both the AppArmor profile and service environment; the
root-owned copy is not updated by the browser installer. Keep
`kernel.apparmor_restrict_unprivileged_userns=1`.
