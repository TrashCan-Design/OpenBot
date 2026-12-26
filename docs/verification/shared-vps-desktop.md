# Shared VPS Desktop

OpenBot's AI engines and agent processes continue running on the local computer. The default VPS SSH config alias identifies the Linux host with Docker. No Google Cloud CLI, published Docker daemon, or public VNC port is needed. OpenBot uses Docker's SSH transport and forwards the desktop viewer through a local SSH tunnel.

In a bot's Computer panel, select Cloud Computer → Self-hosted VPS, then choose **Shared VPS Desktop**. All bots using this mode and the same OpenBot installation connect to one installation-owned container on the default SSH host. **Per-Bot VPS** remains the default for existing and new bots. Per-bot SSH alias overrides are retained for that mode; shared mode always uses the default alias so the desktop remains discoverable after individual bots are deleted.

The container keeps its writable filesystem, browser profile, and installed applications while it is stopped or while OpenBot restarts. Docker's existing `unless-stopped` policy starts it again after a VPS reboot unless it was deliberately stopped. Removing or replacing the container erases its writable filesystem. Keep irreplaceable files in durable storage. The existing managed image limits the container to 4 GiB of the 8 GiB VM and 2 CPUs.

Only one person or bot can control the desktop at a time. **Take control** beside **Sleep** interrupts app and window discovery immediately. An action already sent to the desktop must finish first. Selecting **Take control** again from the same signed-in session replaces its earlier request or viewer. A different session waits its turn.

**Cancel** or closing the panel withdraws a pending request. An unused grant expires after 30 seconds. The viewer enables input after the first live frame. **Hand back** releases control manually. The desktop also returns to the bots after five minutes without keyboard, pointer, wheel or touch input. Screenshots and connection checks do not count as input. When the viewer disconnects it has 15 seconds to reconnect. Handoff closes the viewer and its SSH tunnel before the next owner can act.

If the interrupted bot turn is still active it gets the next bot slot. Other bots keep their order. If the turn ended, use **Resume interrupted task** in its conversation. OpenBot retains a resume point with the last confirmed tool name for up to 24 hours. It saves no tool arguments or desktop image in that record. The bot must inspect the screen again before acting.

Shared-mode MCP actions are dispatched and acknowledged by the local server.
Dropped read connections are recreated on the next request. An interrupted write
is never replayed: it remains journaled and blocks subsequent writes across app
restarts until its real reply arrives or explicit recovery verifies a stop/start
of the same container. General desktop input requires a fresh empty-argument
`get_desktop_state` after acquiring control. On a supported desktop,
`open_bot_browser` with `prepare_only: true` can use window-manager state for
the assigned browser alone. Inspect its window before input and request a
fresh window image before using coordinates. A handover checkpoint or
unreliable desktop state requires visual preparation. A preview or
`get_window_state` alone never authorizes desktop control. See
[browser observations](browser-observations.md) for the separate counters.

Verification in an isolated fixture:

```sh
node_modules/.bin/vitest run server/shared-vps-seat.test.ts server/vps-routing.test.ts server/vps-computer.test.ts server/vps-inventory.test.ts server/vps-hosts.test.ts server/turn-watchdog.test.ts server/mcp-reconnect.test.ts server/mcp-bridge.test.ts src/components/ComputerPanel.takeover.test.ts
NODE_OPTIONS=--max-old-space-size=6144 node_modules/.bin/tsc -b
NODE_OPTIONS=--max-old-space-size=6144 node_modules/.bin/tsc -p tsconfig.server.json
NODE_OPTIONS=--max-old-space-size=6144 node_modules/.bin/vite build
```

The routing fixture starts a disposable OpenBot server with fake Docker, SSH, and agent engines. It tests shared identity, two distinct bots contending through their real turn capabilities, cancellation of a queued person, interruption and hand-off, SSH inspection failure/retry, mode isolation, retained per-bot alias guards, and bot deletion. The MCP recovery fixture uses disposable real processes to check handshake recovery, unknown action outcomes without replay, simulated desktop state retained through reconnect, fresh-inspection enforcement, invalid protocol versions, handshake timeouts, truncated responses, and shutdown. Renderer tests delay the mode PATCH and require it to settle before a status or provision request.

Protocol recovery tests use a cleanup adapter for their known leaf processes. A separate process-tree test uses the production cleanup helper and skips only when a disposable exited-process probe cannot verify cleanup in the test environment. Production recovery stops if process-tree cleanup cannot be verified; it never starts a replacement on that failure. The fixture also tests this refusal explicitly.

These fixtures cannot prove that a particular GCP VM is reachable or that a real Cua desktop/browser works there. A real check requires an SSH alias and Docker CLI in the local OpenBot environment, then two authorized bots taking turns in the same browser session, a controlled SSH disconnect/reconnect, an OpenBot restart with the desktop kept, and confirmation that the viewer tunnel and leases close. Never run that check against the user's live OpenBot data; use an isolated OpenBot data directory and test accounts.

## Server-owned control and durable recovery

The shared proxy now forwards capability-bound JSON-RPC to the local server.
It has no raw Docker transport. The server pins the SSH alias and immutable
container ID, validates arguments, and records each admitted write before
sending it. Client `seen`/`end` reports are refused. Actual Cua replies settle
only their own operation IDs, including replies that arrive after a turn ends.
A lost or invalid reply leaves a persistent recovery barrier in
`shared-vps-operations.json`; restarting OpenBot does not clear it. Corrupt or
duplicate journal identities fail closed. POSIX directory metadata is fsynced;
Windows uses the existing flushed-file/atomic-rename path. Sudden machine power
loss and Windows filesystem behavior still require platform qualification.

Only empty-argument `get_desktop_state` is admitted without control. Authorized
observers share a capture in flight and a 500 ms cache, and cannot refresh the
writer's ownership epoch. Capture-start timestamps are conservative, rather
than timestamps invented when HTTP responses are delivered. Preview frames and
bot observations share this capture path. A separate read transport prevents
an observation timeout from closing an active write transport. Idle transports
expire after ten minutes; connection and write admission counts are bounded.
Concurrent writes from the same owner are refused while one is still running.

The status line and live viewer use one control lease. Closing the panel,
cancelling or leaving the page releases that exact lease. A missed ownership
check pauses input while the panel retries. A second failure or confirmed loss
of control ends the takeover. Queue position is specific to that request, and other people
are labeled Person. Shared loopback joins also use the authenticated viewer
proxy. The server records a viewer operation only when attaching the viewer.
Handoff waits for both viewer proxy sockets to close before releasing
the persistent person barrier. This is connection closure, not proof that all
application work caused by an earlier input has finished.

For an unresolved viewer disconnect, OpenBot retries local closure and checks
the managed guest for a listening viewer with no active clients. Only a positive
result clears a viewer record automatically. Uncertain desktop actions and
interrupted resets still require recovery.

For a genuinely unresolved operation, use **Settings → Bot desktops → Reset desktop**.
This stops and starts the same inspected, managed container. It
never removes/recreates it. Recovery is serialized with lifecycle operations,
and fails closed if identity changes, SSH fails, stop is unconfirmed, or startup
is not ready. Stop the active bot turn first. The confirmation explains that
running work and unsaved application state can be lost; container files remain.
A maintenance journal entry prevents a late operation reply clearing recovery
while stop/start is in progress.

The `Shared desktop safety regression` step in the existing CI workflow runs
these isolated checks before the full shard matrix. Reproduce it with the exact
`pnpm exec vitest run ...` command in `.github/workflows/ci.yml`. Additional
fixtures are `server/drivers/chat-mcp-tools.test.ts` and the same-folder cases
in `server/drivers/acp/shared-process.test.ts`.

The timing fixture measures the local grant and metadata response with simulated
Docker and SSH. A Windows-to-VPS timing run should also measure the first
rendered frame. The Windows client can prepare an authenticated Docker exec
while the Screen panel is open. It waits for authorization and a fresh guest
identity check before connecting to the viewer. Real browser session/file persistence, Windows SSH/process cleanup, Cua
read/write concurrency and physical VM interruption/restart remain unverified.
The lock coordinates one local OpenBot installation using its configured SSH
alias. Other installations, direct SSH, manual VM access and arbitrary commands
outside this gateway are not fenced. Applications, downloads and background
jobs can continue after an acknowledged input; this is not an OS sandbox or a
transaction boundary for every resulting application side effect.
