# Dual-browser foundation verification — 3 December 2026

The guarded implementation is published on `release/0.1.145`. Native Dual-Engine activation and release qualification are blocked. Package version remains `0.1.144`.

## Published implementation checkpoints

| Scope | Published commit |
| --- | --- |
| Phase 0 security environment boundaries and frozen contracts | `6fddbe03d35a40db50f4435c6dfb395fcc4a217d` |
| Phase 1a independent VPS screenshot parity | `acbb6569ddb3ab36b48848662d3bc8ecc6de9744` |
| Phase 2a guarded Vault, routing, runtime, lifecycle and host/viewer foundations | `8b88f0f7f85e98d963989c485e73309e93856693` |
| Phase 4a independent graceful Electron shutdown and prompt guidance | `40e48771251bbdafbb0462680be17a359d1048ed` |

Phase 1a and Phase 2a are independent deliverable subsets. They do not mean the full native container/provider phases passed. Phase 3 binary packaging activation is blocked. This verification checkpoint does not close the Phase 5 release gate.

## Checks and practical limits

| Check | Actual outcome |
| --- | --- |
| Phase 0 environment/credential suites | 2 files / 16 tests passed |
| Container + VPS suites and index-route ratchet | 3 files / 149 tests passed |
| Final focused server foundation suite | 15 files / 399 tests passed |
| Real host integration regressions, included above | 54 tests passed |
| Four inherited test-fixture typing correction suites | 4 files / 502 tests passed |
| Broker suite | 4 files / 102 tests passed |
| New utility-server shutdown node suite | 3 tests passed |
| System-prompt suite | 46 tests passed |
| Typecheck with `NODE_OPTIONS=--max-old-space-size=4096` | Passed |
| Full lint with warnings denied | Passed |
| Localization check | Passed, exactly 16 catalogs |
| Electron syntax check | Passed, 344 modules |
| Packaged-server build/smoke | Passed, exit 0 |
| Isolated control CLI launch, doctor and bot listing | Passed; exact launcher stopped with SIGINT, exit 0 |
| Isolated fake conversation turn | Failed: permission broker could not bind a Unix socket, `provider_error` |
| Full Electron node suite | 1,512 passed, 12 skipped, 2 failed; exit 1 |
| File-size ratchet | Failed on five byte-identical baseline files; no new changed-file violation remains |
| Full `pnpm test` | Incomplete, interrupted with Ctrl-C / exit 130 after confirmed socket EPERM and multiple suite failures |
| Native Obscura/Qutebrowser, hardened container, Windows utility runtime, Android/Companion authentication | Unqualified; prerequisites unavailable |

Counts overlap; do not add them into a supposed unique-test total. The separately executed broker/Electron/packaged-server stages do not make the interrupted `pnpm test` chain pass. Several complete-suite failures beyond the confirmed socket restrictions were not diagnosed individually and must not all be labeled environmental or baseline.

## Audit corrections and evidence

Independent adversarial review and re-review covered the actual host/runtime caller chain. Corrected behavior includes:

- An absent provider refuses before routing-state mutation, synthesized retries, notification or Chrome dispatch. Explicit Chrome remains supported.
- Generation/resource validation reaches retirement listeners and the native close callback, including its repeated authentication export. Cancellation during export cannot tear down the old backend.
- Hydration captures its context before queueing, rejects canceled/replaced contexts inside the session lock, and enters the runtime lane/action barrier before provider work. Human ownership refuses hydration; pending hydration prevents idle close and delays takeover completion.
- Viewer/control hooks export actual secondary/group contexts only when the caller can still see the corresponding thread. Authorization is rechecked inside each context's session lock, preserving other private audiences of the same bot.
- An absent SQLite executable propagates when a cookie database exists. Only an absent database path is skipped; cleanup still targets the verified surviving tree.

The final independent review found no remaining blocker in these corrected paths. Mocked and synthetic tests do not qualify native browser behavior.

## Baseline failures kept visible

The file-size ratchet reports these exact unchanged source files:

| Path | Current size / listed limit | Blob at baseline `e6145dcb0`, also current blob |
| --- | --- | --- |
| `server/container-computer.ts` | 1273 / 1225 | `6ef5990ef454d634752da00355b9bd66d5659b29` |
| `server/drivers/acp/core.ts` | 1767 / 1755 | `18fe35ab6b88cca816590f63326be172f00764a7` |
| `server/drivers/openai-chat.ts` | 1019 / unlisted 1000 threshold | `e13f9dbda889d62c4d1eb489aae208cf04a29ca1` |
| `server/routines.ts` | 1573 / 1570 | `8454e2d9367177bc510dbf85ed915a9e109f9492` |
| `shared/wire.ts` | 1013 / unlisted 1000 threshold | `b928779ff89a0f82fd10495b2c80e441097c8f07` |

An intermediate new `browser-runtime.ts` size violation was fixed by extracting `browser-runtime-env.ts`; the final file remains below 1000 lines. No thresholds, assertions or correctness lint rules were weakened.

The completed Electron node suite failed in:

1. `electron/cloud-home.node-test.mjs`, test `main lists the machine from verified states only, and connects without a dialog`: its source-slicing fixture expects `function rememberCloudHome(`. That marker is already absent in baseline `e6145dcb0`; no hosted-account behavior was restored to satisfy the stale fixture.
2. `electron/use-my-mac.node-test.mjs`, test `lends Chrome only in a grant that says so, and tells only a Cloud that takes it`: the fixture attempts to share `tmpdir()` and receives `HOME_OR_ROOT`. Both this test and `electron/computer-sharing.mjs` are byte-identical to baseline. The security refusal remains intact.

## Isolated fixture evidence

All fixtures used temporary homes/data, fake engines and explicit printed loopback URLs. No live app, real browser profile, real account or `~/.openbot` mutation was used.

Successful read-only fixture:

- `node --experimental-strip-types scripts/control-omb.ts launch`
- Printed URL: `http://127.0.0.1:20446`.
- `doctor --url http://127.0.0.1:20446` returned connected, no health problems, and the expected unavailable-native-browser warning.
- `bots --url http://127.0.0.1:20446` returned the synthetic Fixture Starter.
- Launcher SIGINT cleanup exited 0.
- Persistent fixture log at execution time: `/tmp/openmausbot-verification-evidence/server-1796247019444-6.log`.

Separate attempted fake turn:

- Printed URL: `http://127.0.0.1:21803`.
- `run --bot a7560a86-635c-4a16-9533-abd19d7322cb --text "Reply with the fixture verification result." --wait turn --timeout 30s --url http://127.0.0.1:21803`.
- Turn `4f8e27c5-74c2-4126-a6f1-4c06ced5a8d1` failed once with `provider_error`, `claude: permission broker could not bind a local socket`. It was not replayed.
- Exact launcher received SIGINT and exited 0.
- Fixture log at execution time: `/tmp/openmausbot-verification-evidence/server-1796247211879-6.log`.

Those temporary paths and URLs are dated evidence, not persistent endpoints. A new executor must create its own fixture. Separate tool executions had isolated loopback namespaces, so the successful CLI checks were orchestrated alongside their launcher in the same execution. Do not misdiagnose a cross-execution connection failure as an application defect.

## Commands for the next eligible executor

Read `AGENTS.md`, `current.txt`, `imp_update.txt`, this report, the latest master handoff and `docs/verification/README.md`. Upstream inspection remains explicitly deferred. Preserve `main`, `codex/windows-installer`, `package-win.yml`, application IDs, the 16-language catalog and all banned-item constraints.

```sh
NODE_OPTIONS=--max-old-space-size=4096 pnpm typecheck
pnpm lint
pnpm i18n:check
pnpm check:electron
pnpm exec vitest run server/bot-box/env.test.ts server/credential-env.test.ts server/browser-dual-routing.test.ts server/browser-engine-transition.test.ts server/browser/auth-vault.test.ts server/host/dual-browser.test.ts server/host/browser.test.ts server/browser-engine.test.ts server/browser-runtime.test.ts server/browser/engines.test.ts server/browser-lifecycle-cleanup.test.ts server/qutebrowser-lifecycle.test.ts server/host/shutdown-exit.test.ts server/routes/desktop-viewer.test.ts scripts/testing/index-route-ratchet.test.ts
pnpm exec vitest run server/vps-computer.test.ts server/container-computer.test.ts
pnpm exec vitest run server/drivers/acp/acp.test.ts server/engine-memory.test.ts server/routines.test.ts server/sessions.test.ts
node --test electron/utility-server-stop.node-test.mjs
pnpm exec vitest run server/system-prompt.test.ts
pnpm test
```

Run the complete suite in an executor permitting the legitimate Unix-domain sockets its permission broker requires. Diagnose remaining failures without assuming all have the same cause. Do not bypass the broker or weaken security assertions.

Before native activation, obtain reviewed exact archive sizes/SHA-256 and executable identities/licenses for Obscura and its worker; verify actual CLI/CDP, isolated-world storage and egress behavior. Require Docker/Podman access and real Qutebrowser/Qt execution under the hardened XFCE capability set. Then implement and qualify the real provider, persistent guest profiles, ephemeral guest loopback CDP/stdio tunnels, pinned container/install/package paths, real authentication login/logout/restart/hydration, failure/notice/Chrome sequencing and authenticated viewer/mobile flows. Windows and Android require appropriate platform runners/devices. Do not activate, bump the package version, or claim release readiness before the outstanding gates pass.

After every completed/tested implementation phase, publish only to `TrashCan-Design/OpenBot` branch `release/0.1.145`, verify the expected remote head and exact tree, and have a sub-agent write the next complete master resume prompt. Native blockers do not authorize merging frozen branches or importing upstream code.
