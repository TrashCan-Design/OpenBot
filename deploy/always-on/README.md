# Always-on Linux provisioning

The packaged Windows app offers **File → Set up servers…** for a new, dedicated Main and Second. Choose Main first. Choosing Second authorizes the reviewed setup or resumes an interrupted installation of that pair. Cancel before choosing Second to leave the machines untouched. The optional [Setup Bot guide](../../skills/setup-bot/SKILL.md) explains the choices. Chat has no setup authority.

## Unpublished test builds

Use **OpenBot Pilot** in a separate Windows test profile with two disposable hosts. The [pilot build](../../docs/verification/windows-cross-package.md#three-machine-pilot) uses a separate installation and workspace, skips automatic updates and leaves the normal app's URL handlers alone. It does not copy the existing desktop workspace. Keep production accounts, backups and data out of this test.

1. Compare the installer SHA-256 to your trusted build record. It is unsigned. The checksums supplied alongside the installer establish consistency only.
2. Open **File → Set up servers…**. Compare **Test build SHA-256** to the digest of `pilot.json`, then choose **Use test packages**. The default is **Cancel**. Select Main first and Second last.
3. Both machines receive the two matching Linux packages through the pinned SSH connection. Each verifies the manifest and both file digests, then stages only its own files. The installer skips GitHub release discovery. Network access for prerequisites and provider sign-in may still be needed.
4. Resume with the exact same installer, aliases and Windows profile. A different build, including a rebuild with a reused version and different bytes, cannot replace a staged release. Use **Verify and manage sign-in** after pairing. Pilot has no previous patch to restore.

The pilot manifest SHA-256 identifies the pair. For compatibility the receipt's `commit` field contains its first 40 hex characters. It is not a Git commit. Standard installers and the operator CLI keep the GitHub release checks described below.

## Windows requirements

- Use a local Windows installation with built-in OpenSSH, Tailscale in its standard installation directory, the Windows account's secure storage and an active tailnet connection.
- Save two direct SSH connections in the Windows user's `.ssh/config`. Each needs a unique literal `Host` alias, explicit `HostName` and `User`. The controller also supports `Port`, `IdentitiesOnly` and a single `IdentityFile` using an absolute drive path or `~/`. Use a saved key or agent that can authenticate without prompting. Verify each server's Ed25519 host key independently and save it in `.ssh/known_hosts` before setup.
- The controller reads simple profiles locally. Complex selectors, wildcard groups, `Match` or `Include` make the file ineligible. Profiles using proxies, remote commands or other unsupported directives are excluded. Setup uses strict host checking, the single pinned key for each connection and public key authentication. It disables forwarding and never copies the laptop key.
- Each selected SSH account needs noninteractive installer rights through `sudo -n`. For provisioning the controller sends only the packaged Python modules, a fixed operation and validated data over SSH stdin. Interactive sign-in uses the bundled login helper in a separate pinned SSH terminal. The controller and the isolated remote Python process check the same source digest. The modules run in memory. The app does not accept scripts, installation paths, release URLs or credentials from chat.

## Desktop contract

The native main-process action calls [openSetupBot](../../electron/setup-bot.mjs) with the packaged Electron app, the trusted dialog, secure storage and the local window. A cancelled or failed run returns `null`. Success returns a service-verified status, Main's private HTTPS origin and environment ID, and the laptop's stable Tailscale device ID. The separately authorized laptop worker uses the key created under Windows secure storage. Pairing codes appear only in the native dialog. Acknowledge receipt to delete the remote code file, then enter the code in OpenBot when connecting to Main. Never enter it in chat.

The controller checks the two SSH host keys, machine identities, Tailscale addresses and peer IDs. It binds Main to the laptop ID and worker public key, inspects both machines and checks both staging receipts before activating Second, then Main. After activation it verifies each service again. Each operation rechecks its target before changing the host. A local encrypted recovery record retains the chosen release and the new peer secret across an interrupted activation. Once both services have passed verification, the controller replaces that record with the pinned identities, environment and release without the secret. Repeating setup verifies the recorded release in place. After a host-side upgrade or rollback, Windows accepts a new pin only when both machines report the same verified change from the saved pin, name each other as the peer, pass live verification and retain the saved Main environment.

Resume from the same Windows profile with the same SSH aliases and app build. Stop for private review if a host key, machine, role, worker key or Main environment changed, either receipt is missing or the initial pairing expired without an owner. No automatic credential reset, backup, workspace move or upgrade is part of this action.

## Authorize the laptop separately

Use **File → Run tasks on this laptop** to review model access and concurrency. Each approved model can use its local account and incur charges. After a move, the worker runs only while the original workspace is frozen and the verified Main is selected as home. A busy or locked laptop can delay a task. Turning off the worker clears both model and desktop permissions. Main still waits while that laptop is online.

The optional shared VPS prompt lists the bot, saved SSH alias and compatible models. **Keep text only** leaves the desktop unavailable to that bot. An approved model can receive screenshots and use selected computer tools. Main enforces the bot's tool selection and current approval mode. A one-time approval covers a single operation. Windows uses its own saved connection. The worker protocol accepts no SSH credentials, host commands or new connection definitions.

For a rehearsal, set up a disposable shared desktop before moving the workspace. The same bot, alias, browser profile and tool selection must match on both sides. Windows checks the managed container and image before connecting. With the bot's automatic start setting and a fresh owner approval, the worker can start that same stopped managed container. It cannot provision or replace a desktop. If the owner takes control, the bot needs a fresh observation after control returns. If a desktop change loses its acknowledgment, verify the outcome and cleanup before releasing the held step or repeating any action.

## Current boundaries

- The scripts target Ubuntu 24.04 or 26.04 x86-64, systemd, cgroup v2 and the distribution Python 3. They require installer rights on the selected host. No cross-compilation or local Node build occurs.
- Both machines need an authenticated kernel-mode Tailscale installation, a healthy tailnet, `tailscale0` and visibility of their selected peer. Main also requires MagicDNS, Tailscale HTTPS and the primary laptop's stable Tailscale device ID. Wazuh presence is inventoried only. Neither Wazuh nor any existing Tailscale login, ACL, route advertisement or unrelated Serve handler is managed here.
- Setup supports initial installation, repeated verification and a confirmed return to the retained previous patch. The operator CLI also supports compatible staged upgrades. Ordinary activation refuses to replace a workspace or change the active version. The owner handles job draining, migration, compatibility review and interactive authentication. No backup, data import, VPS deployment, real task or synthetic keepalive is initiated.

## Install prerequisites and open sign-in

The initial probe checks for trusted executables, Node 24 on Main, Python CSV and SQLite support on Main, and Ubuntu's non-setuid bubblewrap on Second. Correct a broken or untrusted installation privately. Setup never replaces it. During first installation the Windows dialog can offer the following choices for an absent program on a new host.

| Host | Prerequisite | Source |
| --- | --- | --- |
| Either | Tailscale | Already configured official stable Ubuntu APT repository |
| Either | systemd-zram-generator, when zram is absent | Ubuntu APT |
| Main | OpenSSH client | Ubuntu APT |
| Main | Node 24 | Already configured NodeSource 24.x APT repository |
| Main | Docker client | Already configured official Docker Ubuntu APT repository |
| Second and Main when staging Codex | bubblewrap | Ubuntu APT |
| Main or Second | Codex on Main, AGY on Second | Independently verified standalone Linux x86-64 executable staged by the owner |

Review the host's package sources and signing keys privately first. Setup does not import keys, add repositories or run downloaded installer scripts. Each missing package requires native approval for the named machine. The installer simulates the exact version before installing it and refuses plans that would install, upgrade or remove another package. When additional dependencies are required, review those separately. An interrupted package operation leaves a root-only attempt record and blocks retries until private review. The Docker daemon and DuckDB are excluded.

For an absent CLI, stage the unmodified official executable in the root-owned directory `/opt/openbot-prerequisites` under the exact name `codex` or `agy`. The directory and executable must be protected from non-root writes. Independently check the publisher and binary digest. Approve the SHA-256 shown in Windows only if it matches. Setup verifies the bytes again before installing a new file in `/usr/local/bin`. An existing program, symlink or different digest stops the installation. The displayed hash alone cannot establish the publisher.

Codex 0.180.0 needs `codex-code-mode-host` beside `codex` for tool calls. Stage both from the same verified Linux distribution. Setup checks the installed binary for the helper name and requests a separate hash approval for a missing helper. If Codex is outside `/usr/local/bin`, install the matching helper beside it through the original installation method. Verify an actual tool call after sign-in.

On a new machine that reports a missing Tailscale login, Windows offers a private SSH terminal using the selected pinned host. Complete the login there. Setup rechecks the same machine's identity and private network membership. After initial pairing, choose the same pair and **Verify and manage sign-in**. Windows can then open Codex device sign-in as `openbot-main` or AGY sign-in as `openbot-second`. Use **Skip** for existing logins. The installer checks Codex login status before starting a device flow and checks that AGY advertises `acp --login`. Both sign-in commands run inside Ubuntu bubblewrap with only the provider home writable on disk. An existing Main without trusted `/usr/bin/bwrap` requires separate installation of bubblewrap for this optional flow. The owner must verify the intended accounts privately. A terminal exit does not certify a working provider session. Never share codes, terminal output or private links in chat.

## Invocation contract

Run the entry point with the distribution's Python 3, bytecode disabled and a clean environment. For example, `/usr/bin/python3 -E -s -B provision.py resolve` queries the fixed public GitHub repository and returns a pin containing the stable version, commit and SHA-256 of the readiness manifest. It searches up to 30 recent published releases. No arbitrary repository, asset URL or executable path is accepted. The trust anchor is the repository's GitHub HTTPS API and verified release identity. These checks do not independently attest the build environment or provide a separate publisher signature.

Every host command accepts the same `--version`, `--commit` and `--manifest` pin. Use `--role main --peer-ip SECOND_TAILNET_IPV4 --primary-device-id PRIMARY_STABLE_ID --primary-worker-key WINDOWS_PUBLIC_KEY` on Main and `--role second --peer-ip MAIN_TAILNET_IPV4` on Second. All inventory output belongs on the private setup channel.

1. Run `inspect` on both. This is a read-only check of prerequisites, registered peer identities, available swap, storage, memory, CPU limits, known workspaces, listener conflicts and Serve configuration. The controller compares the returned machine identities and cross-checks both peers before proceeding. On a new host missing only `systemd-zram-generator`, `inspect` reports that package. Windows asks for a separate approval bound to the selected machine, then sends `install-zram` and repeats `inspect`. Denial makes no package change. The installer refuses this action once a release or workspace has been staged.
2. Run `stage` on both with the same immutable pin. Each host checks the installer tag, release state, GitHub digests, manifest, checksum list and both downloads. Only the role's package is installed under `/opt/openbotdeploy/<version>`. Main accepts only a bounded tree of regular files and directories under the expected paths. It rejects symlinks, traversal, native modules and conflicting files. A repeat stage checks the existing tree. The controller must have two successful matching stage receipts before proceeding.
3. Generate one random 32-byte base64url secret for this installation in the trusted controller. Deliver the same value over each authenticated channel as a closed, noninteractive stdin stream. Preserve it in the controller's protected credential store across an interrupted first installation. Never put it in an environment variable, command, transcript or ordinary output. Existing service-owned peer files are retained.
4. Run `activate` on Second first. The installer verifies the staged tree again, creates the dedicated account and separate private directories, checks the AGY server version and protocol as the service account and configures resources. The service binds only its Tailscale address on port 8798. Complete any required official AGY login privately as `openbot-second` using its service home. Validate sandbox and CLI compatibility before enabling real work.
5. Run `activate` on Main. The loopback server uses port 8799, service trust, lightweight execution and the selected laptop ID. An existing matching private HTTPS root is reused. The installer creates a missing root only when port 443 is free. It never enables Funnel. The service check compares local and private HTTPS environment IDs. It probes Second with a nonexistent random job ID over a socket bound to `tailscale0`, first without authorization and then with the private credential. No job is submitted.
6. First startup uses a temporary service drop-in with a root-only stdin file. After the listener and environment checks, Main creates a single-use ten-minute pairing code in root-only `/run/openbotdeploy/pairing.json` and removes the startup drop-in and secret. The Windows controller verifies the environment again before private delivery and deletes only the acknowledged code. Subsequent devices pair through the authenticated owner. Complete Codex sign-in as `openbot-main` and authorize the existing VPS separately.
7. Run `verify` against each host and repeat after reboot. This checks the pinned installation, service definition, resource thresholds, enabled service, listener and relevant readiness probes. It does not prove an overnight run, credential renewal, memory capacity under load or laptop failover.

## Recovery and capacity

The per-host lock is under `/run`. The root-only receipt in `/var/lib/openbotdeploy/receipt.json` records the verified machine, role, peer, release pins, tree hashes and installation phase. No bearer or pairing code is journaled. Resume with the same pin and role. Preparation and startup reject a different release, including a newer one. An activated service is checked in place without resetting its settings, login, credentials or grants. A partial file, mismatched installation, changed host identity, occupied path, unknown boot configuration or expired initial pairing without an owner requires private recovery review. Do not clear receipts, reset Serve, start a second scheduler, overwrite a token or blindly rerun a failed migration.

Before requesting the first pairing code, setup records Main's environment ID and systemd invocation ID. If the request loses its response, setup stops for private recovery. It cannot request another code on retry. If the private code file was written, setup can complete service verification and recover the original code in the same invocation. Restarting Main invalidates outstanding codes. Windows receives an expiration notice when the service restarts or the runtime file disappears before acknowledgement.

### Share a desktop folder with a linked phone

Open **Server execution → Linked devices** on the desktop that lends the folder to Main. Link the phone by checking its code on both devices. Under the phone's name, expand **Text folders** and choose **Allow search only** or **Allow search and edits** for each folder. Editing also permits reading supported text files and approving AGY replacements. It requires a writable folder and a desktop that supports verified replacement. Linking alone grants no folder access.

Choose **Stop sharing** to withdraw access to one folder. A desktop reconnect clears the grants. Refresh and grant access again if needed. The phone never receives the desktop's terminal or screen permissions through this link.

### Review an interrupted file change

If a write was leased and its result is uncertain, Main blocks further writes in that folder and bot commands and screen actions on that computer. Check the result from the original message or phone first. A successful desktop receipt and matching destination are both required for automatic confirmation.

1. On the original desktop, keep the same writable folder connected. Open **Server execution → Unconfirmed file changes**. Select **Check current file**.
2. Verify that the write and its helper have stopped. Inspect the destination and any hidden `.openbot-*.tmp.bak` file beside it. Preserve any needed versions and finish repairs privately. Refresh the list and check the file again after repairs.
3. Confirm both checks and select **Release folder hold** within five minutes. Main reads the file again and rejects a changed destination, a busy desktop or a different registration. The receipt records the inspected hash and review time. The original write stays unconfirmed and cannot run again. On the phone, check the pending edit to retrieve this outcome.

If the original desktop or file is unavailable, keep the hold and arrange private recovery before switching releases. Do not delete the receipt or the backup to clear the warning.

### Withdraw a staged upgrade

For an unused newer version, run `unstage` directly on each host with the same role, peer, laptop options and **newer release pin** used for `stage`. This operation is unavailable to chat and the Windows setup action. It verifies the active service in place, checks the newer tree against the host receipt and moves only that directory to `/opt/openbotdeploy/.withdrawn-<version>`. It preserves the files and uses the same disk space. An interruption after the rename can be resolved by repeating the same command. To restore the stage, run `stage` with the same pin. The installer verifies both downloads and the withdrawn tree again.

Withdrawing a stage leaves the active version, service units, Serve routes, swap and workspace unchanged. The installer refuses to withdraw the running or retained previous version.

### Roll back the active pair from Windows

Use the same Windows profile, saved connections and laptop identity that verified the installed pair. Start with the compatibility review and service drain in steps 1 and 2 below. Confirm that both hosts retain the same previous patch and that it can enforce the current workspace and job records.

1. Open **File → Set up servers…** and select the same Main and Second. Choose **Review rollback…**.
2. Check both aliases and the current and previous release commits. Confirm idle services, data compatibility and your recovery choice. Choose the verified backup option only after personally verifying a requested backup. Neither choice exports or restores data.
3. Windows checks the drained hosts, relays a fresh Main receipt to Second, verifies Second and supplies its receipt to Main. Both services must pass verification and Main must preserve its environment before Windows saves the previous pin. Keep execution paused until the checks in step 5 below are complete.
4. After a lost response, reopen **Review rollback…**. The controller recognizes an already verified host, checks a running candidate in place and requires explicit review before restarting an interrupted candidate. A changed peer, mismatched release, incompatible data, uncertain stop or different environment requires private review. Use the operator recovery procedure below to abandon an interrupted change.

### Operator-controlled upgrade and rollback

Use only a trusted local copy of these scripts on each host, including [idle.py](idle.py). Run with the same role, peer, primary device and worker options as the original installation. These commands are unavailable through chat. The Windows rollback action uses the same host checks and performs the peer receipt exchange for you. The owner must authorize the exact change. Rehearse this procedure on disposable hosts before rollout.

1. Verify both current services. Record the release pins, environment and host identities privately. For an upgrade, resolve once and stage the same pin on both hosts. For rollback, select the immediately previous lower pin already retained on both machines. Both builds must use protocol 1 and the same major and minor version. Confirm from the release changes that **both** binaries can read and enforce the current workspace, assignment, permission and receipt formats after the change. The installer checks known schema and work state. It cannot infer migration safety from version numbers. Stop for separate recovery if either direction is incompatible or uncertain.
2. Disable AGY delegation and pause execution on Main. Reconcile laptop and server jobs, pending results, desktop operations and external effects. Verify the current owner and outcome of each operation. Only after draining, stop and disable the dedicated Main service, then Second. Keep the workspace paused throughout. The installer will not kill processes, discard work, change execution policy or choose a backup location.
3. Run `check-switch` with the destination pin on both hosts. Each checks the source and destination trees, exact installed unit, stopped and disabled service, ports and service-account processes. An isolated Python process running as the service user checks paused Main policy, SQLite receipts, desktop activity or Second's storage format and job records. A nonempty offline SQLite write-ahead log or rollback journal needs separate recovery. Never remove it to bypass the check.
4. Run `upgrade` or `rollback` on Second with the destination pin and the options below. Supply Main's fresh `check-switch` JSON as closed stdin. Verify Second with the destination pin. Pass that `verify` JSON on stdin to the matching change on Main. Transfer these private receipts over the authenticated operator channel. Check their machine IDs independently. They are time-limited to 15 minutes and cross-checked against the paired identities and complete pin. They are not signed and rely on the trusted channel.
5. Verify both services again. Use Windows setup to verify the same pair and refresh its encrypted pin before any subsequent release change. Confirm the original environment, task history, result receipts, login status and access controls. Only then restore the previously approved execution and AGY settings.

Each change requires `--from-commit CURRENT_40_HEX_SHA --confirm-idle --confirm-compatible` and one explicit recovery choice. Select `--recovery retain` to retain the previous binary and current workspace without an export, or `--recovery backup-verified` if the owner requested and independently verified a backup. Neither option performs backup or restore. A rollback never replaces newer data with an old copy.

### Expired AGY results

Before stopping either service, use **Check result** on the original pending AGY message. If the result expired on Second after import, Main verifies its saved reply and attachments against the original request and receipt. A matching acknowledgement on Second then clears the maintenance block. A lost response can be checked again without starting the job again.

If the machines disagree, the reply was never imported or a service lacks this recovery operation, keep the hosts paused for private review. An older Main may already have closed a request without notifying Second. Second retains compact receipts for seven days after the later of the final job update and staging deadline, with a sweep every 30 seconds while running. Receipt cleanup does not establish delivery. Never edit a receipt or repeat the job to make a check pass.

### Interrupted release change

Run `inspect` with the same target and pin. During maintenance, `active` names the last verified version. The pending receipt reports the source, destination, installed unit version, current service state, health and last check. The installer writes the transition before atomically replacing the unit and uses a temporary systemd override to suppress automatic retries during startup. It checks the selected listener, running AGY executable or Main environment, peer authorization, private HTTPS and work receipts before enabling normal restarts. No initial pairing code is issued during a switch.

- Repeat the same change with fresh peer evidence. A running candidate is verified in place. A failed or interrupted startup on an inactive host requires private review, another idle check and `--confirm-restart`. If an enable operation or its final acknowledgment was interrupted, verify the service state before retrying. Unrelated setup mutations remain blocked while a switch is pending.
- To abandon a pending change after reviewing data compatibility and draining again, use `abort-switch` with the original pin, original commit, explicit confirmations, recovery choice and fresh peer evidence for that original pin. Restore Second first. If Second already completed an upgrade, use its ordinary `rollback` instead. If it already completed a rollback, select the retained newer version with `upgrade`. An unchanged Main can produce the original-pin `check-switch` receipt while stopped. Restore an unchanged service manually to its prior enabled state after checking its unit, then verify both services.
- A changed unit, account, storage format, release tree, unconfirmed stop or mismatched environment requires private recovery. Do not edit a receipt, clear application state, remove unrelated systemd overrides or force a downgrade.

### Capacity

Existing disk swap stays active. On supported ext4 hosts an additional managed file supplies only the shortfall toward 4 GiB. Its systemd swap unit leaves fstab intact. Existing higher-priority zram of sufficient size is preserved. Otherwise a dedicated generator configuration requests 512 MiB at priority 100 if no competing manager is present. The installer never calls swapoff, resizes a live file or adjusts Wazuh. Review existing surplus or incompatible capacity explicitly. The service limits and memory profile are initial trial values and need qualification on both 1 GB machines.

## Isolated checks

From the repository root run `/usr/bin/python3 -B -m unittest discover -s deploy/always-on -p 'test_*.py'` and `node --test electron/setup-bot.node-test.mjs`. Tests use synthetic releases, disposable directories, mock SSH channels and mocked inventory. Where available, `systemd-analyze verify` reads the generated units under a temporary root. The suite performs no installation, remote connection, service change or swap activation.

Review any Python source changes before updating `SCRIPT_DIGEST` in [the SSH transport](../../electron/setup-bot-ssh.mjs). The SHA-256 input is UTF-8 `JSON.stringify` of a plain object with keys `release`, `resources`, `host`, `prerequisites`, `idle`, `login`, `provision` in that order. Each value is the corresponding Python file decoded as UTF-8 with CRLF normalized to LF.
