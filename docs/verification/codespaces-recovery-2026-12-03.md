# Codespaces recovery evidence — 3 December 2026

The published application is `2345a53362825ca29ceb104334d0f74e9b526428`, tree `e19d8c5ab7f609363ad7815d1df8fda3dccd4a84`, on `release/0.1.145`. Version remains 0.1.144. Implementation through Phase 5e is already published. Chat instructions and committed history survived; old temporary binaries, logs, private container storage and the unfinished test process did not. The earlier run remains incomplete with unknown final exit.

New evidence and executable qualification harnesses are retained under the private persistent directory `/workspaces/.openbot-verification/resume-20261203-sm5_llko`. Large reproducible archives/private image storage remain under owned temporary paths; they must be reacquired after executor loss. No native provider, image layer, manifest or release activation follows from this recovery.

## Environment restored and executed checks

| Check | Actual outcome | Limit |
| --- | --- | --- |
| Node / package manager | 24.22.2 / 10.33.0 | Verified in target project cwd; Corepack outside the project chose a different version during harness preparation, which was corrected before launch. |
| Dependency restoration | `pnpm install --frozen-lockfile`, exit 0 | No lockfile/package-manager configuration drift; existing build-script allowlist preserved. |
| Typecheck | 4096 MiB heap, exit 0 | Separate static check. |
| Electron syntax | 344 modules, exit 0 | No packaged platform proof. |
| File/route/verification ratchets | 3 files / 9 tests passed, exit 0 | Limits/assertions unchanged. |
| Broker tests | 4 files / 102 passed, exit 0 | Separate pipeline stage. |
| Container/VPS suites | 2 files / 148 passed, exit 0; no skips | Includes actual JPEG conversion with restored isolated Pillow, not actual native browser/container E2E. |
| Full Electron node tests | 1514 passed / 12 skipped / 0 failed, exit 0 | Separate stage; real Windows/macOS/package targets remain unqualified. |
| Persistent runner tests | 10 actual subprocess tests passed; cross-tool detached survival passed | Harness behavior only, not application success. |
| Complete `pnpm test` | Running on clean detached exact published SHA/tree | No complete pass exists. Index suite has reported 38 failures and delta-context 2; keep the complete run alive and preserve its final result. |

Pillow 13.0.0 was installed into a private Python 3.14.2 virtual environment from the exact official PyPI wheel, 7142574 bytes, SHA-256 `e91c2b1cbeae768c98752e67e717e283d68dae45717b41f2d91eaee648e37b7d`. Actual JPEG/zlib/WebP capability probes passed. Its binary directory is explicitly included in the sanitized full-run PATH, so the formerly skipped JPEG test executes. This does not install Pillow into the production browser guest.

The complete Electron run's twelve skips are explicit: two Windows PID-identity cases; three absent-machine-ID cases; a recycled-root-PID case because this runner can signal PID 1; two Windows terminal cases; case-insensitive and Unicode-normalizing filesystem cases; a macOS Swift modifier case; and Electron relaunch. Skips are not passes. The previous lending timeout did not reproduce in this full run; its old cause remains unestablished.

## Durable complete-run identity

Actual command is unchanged `pnpm test` in `full-suite/source-2345a53362825ca29ceb104334d0f74e9b526428`. Run directory is `full-suite/run-8043bb9351d54e95b8f2941dafe5eed7`; `output.log`, `status.json`, `launch.json`, `tools.json` and eventual `result.json` retain evidence. The runner uses private homes/temp data and an explicit credential-free environment, exact process identities and pidfds, source/dependency verification before and after, bounded owned cleanup and orphan detection. A vanished runner with no terminal result is unknown, never passed. Ten real tests cover success, nonzero exit, signal, missing executable, detached survival, isolated interruption, descendant/orphan cleanup without affecting unrelated processes, source-postcheck errors preserving actual child exit, and unexpected runner death.

The source is separate from pending integration edits. Never edit that running snapshot or stop it because partial failures appear. The command's `&&` chain means an early Vitest failure prevents later stages; separately passing broker/Electron stages do not make the chain green.

## Fresh native and legacy evidence

Unix socket bind/round trip/unlink passed. Disposable Docker and private rootless Podman/VFS fixtures passed actual nonroot/capability/no-new-privileges/seccomp/read-only/private-temp/network/resource checks and exact owned cleanup. These are facility facts, not application acceptance. Docker/user containers were not pruned or relocated.

The approved pinned XFCE base and Obscura 0.2.8 archive were reacquired and rehashed against recorded exact expectations. Real native tests reproduced URL-cookie filtering failure, named-world page visibility and two RFC6455 Close acknowledgement failures. The native pre-start profile path works in tested cases but requires canonical storage filenames; native CDP startup snapshots can resurrect cleared auth across replacement connections, and profile deltas persist on connection close. Keep the raw failed outcomes and corrected harness chronology. The earlier apparent navigation timeout was a 127-byte frame parser defect in the test harness; boundary tests now cover that parser. No native hang is established by those old timeouts.

Real explicit-proxy probes observed allowed/denied document, subresource, fetch and XHR requests, loopback refusal, no fallback from a dead proxy and metadata refusal. The WebSocket assertion failed because the native implementation reports OPEN without actual network transport; this is unsupported functionality, not measured proxy bypass. These probes do not qualify the production egress adapter.

The Qt candidate uses qutebrowser 3.7.0, PyQt6/Qt 6.12.1, WebEngine bindings 6.140.1 and engine 6.140.0. Exact official source/fix ancestry and actual loaded version/security-patch metadata were reviewed. The separate [Qt Network system-Brotli advisory](https://www.qt.io/blog/security-advisory-cve-2026-111497-qt) required a patched Debian backport; actual loaded hashes and HTTP decompression were checked.

Actual fixture `qt-execution-2eb3118704b946f08f3d2af09edca5c8.json` passed 32 checks with unchanged source hashes, guest exit 0, stopped/not-OOM state and exact cleanup 0/gone. It used UID 1000, actual effective/permitted/bounding masks 0xc0 (only SETUID/SETGID), no-new-privileges, seccomp and the approved private XFCE base. Tests established real XFCE session/window manager/panel, display :1, native imports and versions, loopback-only ephemeral CDP, parsed final Qt Chromium flags with an exact loopback Origin and no wildcard, untrusted-Origin 403, actual page CDP evaluation and hint invocation. Earlier cap0 and failed setup/parser attempts remain separate outcomes. Independent review rehashed the actual evidence and matching source, checked the loaded patched libraries and visually confirmed the hints, clearing this subset. Guest-test SHA-256 is `ec3c59ed680d468db9f43da16c553f86b3366526c565e455d9ed24b95c97cd28`; evidence JSON SHA-256 is `bebd514490cbfe8d2d922993bd15474c89028942b3373d51674cb7a65871c0ae`. No production tuple/pin/image/provider/package activation follows.

The coordinator visually inspected the actual 1280×720 screenshot and confirmed visible uppercase AA/AB badges on the disposable XFCE Qutebrowser window. Retained image SHA-256 is `a2c6b329b6360ffec66ef302ae28c115d52b60f499238d97539d56d22d4f4f9c`. This proves rendered hints for that fixture, not foreground CUA input, real authenticated viewing or shutdown/WAL acceptance.

![Qutebrowser showing AA and AB hints on the private XFCE fixture](assets/qutebrowser-hints-2026-12-03.png)

The existing pinned legacy engine and Chrome headless shell were restored privately. All 297 manifest entries, hashes, architecture, licenses, version probes and structure-only smoke passed. Full live smoke failed at the unchanged non-container Linux sandbox guard. Its aggregate restore command exited 1. Do not remove container markers, disable sandbox or report that structural success qualified the native package. Actual agent-browser 0.37.0 help lists only Chrome/Lightpanda engine names; Obscura is not a selectable engine in that pin. Lightpanda remains prohibited. Future provider integration needs verified native MCP/CDP compatibility plus independent egress, not the stale `--engine obscura` assumption.

Actual guest tooling acceptance passed ten checks for SQLite WAL checkpoint/reopen integrity and socat TCP/Unix stdio round trips, using verified Debian packages in the browser namespace. This does not qualify the complete guest shutdown/tunnel adapter.

A separate actual native MCP export experiment initially passed 21 checks and failed two. Its expanded fresh-write/readback witness fixture passed 32 and failed the same two, with aggregate exit 1, unchanged source hashes and exact cleanup 0/gone. A constant empty-state flush captured current cookie/storage files while the process was alive and retained tested hostOnly/session/HttpOnly/prefix/SameSite properties. Native state export omits hostOnly, and the flush success response ignores actual disk write errors; stale readback was observed under forced I/O failure. The private fixture's exclusive backup/new-inode witness and complete state validation rejected stale files, wrong values/origins, absent hostOnly and forced write failure without altering the saved auth backup. Those fixture checks do not implement production serialization, private file guards or model/transport isolation. No successful response alone establishes safe export, and no production adapter was created.

## Work preserved and next acceptance

The user's `fast.txt` edits are preserved. Four pending upload/persona files remain uncommitted and are paused under the latest instruction to finish environment restoration and unfinished checks first. Six selected API cases pass, but the combined upload check still has an existing async-copy timeout; its isolated one-case pass does not make those combined runs green. No application phase publication has happened since Phase 5e. The Phase 5d/5e subagent handoffs await documentation delivery.

Finish the immutable complete run, classify every failure/skip, finish and independently review the actual hardened Qt/native/tool fixtures, then resume coherent application corrections. Keep exact source/command/exit/evidence identities and publish tested subsets with a post-push subagent handoff. No upstream access, protected branch/workflow change, version/tag/release publication, live profile/account testing, broker/egress/owner/claim weakening or fake readiness is authorized.

| Limitation name | Severity | Solvable or not | Description | Potential solution | Potential bypass and consequences |
| --- | --- | --- | --- | --- | --- |
| Complete application result | High | Execution/fixes pending | New full run is active and already has index failures. | Let it finish, preserve status and diagnose independently. | Partial counts cannot stand for a pass. |
| Native compatibility/auth lifecycle | Critical for activation | Requires a compatible verified implementation | Strict hydration semantics fail; connection replacement can revive startup auth. | Verified native state/flush/lifecycle path or a compatible reviewed version. | Page-world secrets, broad raw export or blind reconnect violate the contract. |
| Qt production integration | Critical for activation | Further integration/acceptance pending | Hardened XFCE/hints/CDP fixture passed; real auth, egress, lifecycle, CUA and packaged integration remain distinct. | Complete final review and real provider/transport/platform acceptance with patched dependencies. | A GUI fixture alone cannot establish production readiness; privileged containers or wildcard DevTools origins invalidate qualification. |
| Legacy package sandbox host | High | Appropriate host needed | The actual live smoke refuses this Codespace container. | Run retained complete smoke on a supported non-container host. | Disabling the guard/sandbox changes the safety claim. |
| Native platforms/devices | High | Suitable runners/devices needed | Linux tests do not qualify Windows/macOS packages or Android viewing. | Disposable platform/package/device tests. | Mocked platform tests are narrower evidence. |
| Temporary large artifacts | Medium | Reacquisition supported | Binaries and image graphs may disappear on executor restart. | Keep reusable tests, measured pins and results persistently; reacquire exact bytes. | Old paths cannot prove current facilities. |
