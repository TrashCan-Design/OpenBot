# Upload and prompt-preview contract verification — 3 December 2026

This completes the independent Phase 5f fixture/copy correction on `release/0.1.145`, following published application checkpoint `2345a53362825ca29ceb104334d0f74e9b526428` and documentation delivery `ead0ef17371adf8aa0968757923f373f185e3d36` (tree `8ed0c6f144bdccae11c028b44e7ccafc7064ef2f`). Package version remains 0.1.144. Native activation and complete release qualification remain open.

## Problem and behavior

The shared upload limits already permit 100 MiB per file and batch. Two fixtures still expected rejection at 25 MiB plus one byte, and the file-staging refusal incorrectly described a 25 MiB limit. The staging helper now formats the existing shared limits into both refusal messages. Limit comparisons, allowed paths, pinned descriptors, copy loop, cleanup, capability checks and browser dispatch are unchanged.

Five additional real-filesystem cases verify acceptance above the old 25 MiB threshold, exact 100 MiB file and batch acceptance, and one-byte-over file/batch refusal without staged leftovers. Successful copies are compared byte for byte, with the original sources preserved. The existing oversized-file security test still proves refusal before reading any bytes, now at the correct boundary.

The asynchronous-copy test retained its event-loop yield assertion but used an expensive generic equality matcher for two known 2 MiB Buffers. Independent measurement of the actual Vitest equality function took 22668 ms versus 0.265 ms for `Buffer.equals`; final-byte and length mismatches were both rejected. The test now uses bytewise equality, checking every byte and length without raising its timeout or weakening assertions. Earlier combined runs with a 20-second timeout remain failed historical executions.

The system-prompt preview fixture expected 78 bytes for its unchanged literal OpenBot identity text, which actually contains 74 UTF-8 bytes. It now calculates the expected length from that fixed literal, preserving exact text, section, total-byte/token, computer guidance and sign-in assertions.

## Actual execution and review

| Check | Result | Scope |
| --- | --- | --- |
| Upload suites | 2 files / 25 passed / no skips, exit 0 | `server/browser-upload.test.ts` and `server/browser-upload-security.test.ts`; actual file reads/writes and boundary copies |
| Selected API cases | 6 passed, exit 0; 316 filtered/unexecuted | `server/index.test.ts`: file size, batch, changing source, cancellation, disk failure and system-prompt preview |
| File/route/verification ratchets | 3 files / 9 passed, exit 0 | Existing limits, route structure and documentation references remain intact |
| Isolated control fixture | Doctor, bot listing, one completed synthetic conversation and messages passed; launcher SIGINT cleanup exit 0 | Explicit URL `http://127.0.0.1:22099`, temporary data/home and repository fake engine; no native/model/platform claim |
| Independent code/caller review | Clear for the exact hashes below | Preserved security/capability checks and assertion strength; no claim that unit/API fixtures prove native browser behavior |

These commands used an isolated home and explicit credential-free environment with Node 24.22.2, pnpm 10.33.0 and the restored private Pillow interpreter. Durable command/exit/log records are under `/workspaces/.openbot-verification/restart-1950-coordinator`. Counts overlap earlier runs and must not be added into an invented unique test total.

The actual foreground fixture used `node --experimental-strip-types scripts/control-omb.ts launch`, printed server PID 30447 and `/tmp/openmausbot-verify-data-duzMVp`, and received exactly one `run` request using its explicit printed URL. Task `af0c36be-26dc-4ec3-8a80-e27cbb666738` settled completed with the fake-engine reply. `wait`/messages state and the server log were retained privately, then the exact launcher was stopped with Ctrl-C and exited 0. These dated paths/ports are not endpoints to reuse.

| Reviewed source | SHA-256 |
| --- | --- |
| `server/browser-upload.ts` | `bf91b01845d83f72ccc26a76203f530fc31291e6a98815be21ff1a9d037ef847` |
| `server/browser-upload.test.ts` | `fc97b8adbd8b6ed4c8daf15258884c2c3226ab222f3b0ff5119a13b314ac25bd` |
| `server/browser-upload-security.test.ts` | `ef6e047e328a6bcc85fc073576a075ee734de784784141e2e00eff4903fd9713` |
| `server/index.test.ts` | `289775e9e90a1123a165334ad0ae238eb201c2e24c72f5986f21353f64848958` |

## Restart and complete-suite status

A second workspace restart changed the actual boot identity and removed temporary browser assets/image storage and the previous full-test processes. Persistent reports, scripts, raw logs, copied fixture evidence and the published handoffs survived. The old `run-8043bb9351d54e95b8f2941dafe5eed7` has no terminal result: its final exit is unknown and it is no longer running. Its 175 completed-file summaries include 23 failing files; those are partial observations, not a final suite summary. The user's latest `fast.txt` edit was preserved separately from this phase.

Fresh environment recovery reverified exact assets and the private hardened facility. The Qt/XFCE fixture again passed 32 checks, with source identity and exact cleanup verified and visible AA/AB badges independently inspected. The complete native diagnostic run passed 111 of 120 checks, retaining nine compatibility failures and aggregate exit 1. Guest SQLite/socat checks are included in those counts. These results do not activate a native provider or native packaging. A bounded private cache retains 297356604 bytes of exact reviewed archives/wheels/packages with hashes and private modes; image graphs, virtual environments and bulk test data remain disposable.

The test runner required two substantive corrections before a trustworthy new full run: identity collection must not replace a previously verified process with a reused numeric PID; and a subreaper must reap adopted children while preserving the main command's own exit status. Actual kernel witnesses found all three failing MCP helper processes in zombie state under the old subreaper. The unchanged selected cases then passed with the corrected reaper. Its handler stops before postcheck subprocesses so their statuses cannot be consumed. Fourteen harness tests and independent review cover these corrections. They are verification infrastructure outside the application, not a product assertion change.

Twelve isolated failing-suite reproductions recorded 286 passes and 61 failures with complete assertion traces. A prematurely launched full run was explicitly interrupted with SIGINT/returncode -2 to correct the runner; exact owned cleanup completed and that result remains interrupted. The three later helper-case passes do not retroactively change those failed commands. Other fixture/software failures remain individually unresolved. A new unchanged `pnpm test` must run to completion on the exact published Phase 5f source. No complete green-chain claim exists, and separately passing broker/Electron/package stages cannot supply one.

## Remaining limitations

| Limitation name | Severity | Solvable or not | Description | Potential solution | Potential bypass and consequences |
| --- | --- | --- | --- | --- | --- |
| Complete test-chain qualification | High | Execution and fixes pending | Restarted runs have no full successful result; remaining failures have durable traces. | Complete the reviewed immutable-source pipeline and diagnose every failure/skip. | Partial totals or isolated passes cannot establish a full pass. |
| Existing Codespace idle setting | High for long execution | No documented update API for the existing instance | Current idle timeout is 30 minutes; supported longer defaults apply to newly created Codespaces. | Use an appropriately configured stable executor and retain durable evidence. | An undocumented setting change or synthetic activity is not a verified solution. |
| Persistent disk capacity | High | Manageable within measured budgets | Reviewed asset cache and logs share the constrained workspace volume. | Keep bulk fixtures/checkouts temporary, retain small results and rehash bounded cache entries. | Broad pruning or deleting user data risks unrelated work. |
| Native compatibility and integration | Critical for activation | Further verified work required | Nine actual component failures and unimplemented provider/package/platform acceptance remain. | Preserve strict boundaries and qualify real native state/transport/lifecycle behavior. | Broader CDP privileges, page-world secrets or mock readiness violate the contract. |
| Legacy package sandbox host | High | Appropriate host required | Real live smoke refuses this container host; structural/version checks passed. | Execute the retained complete smoke on supported non-container Linux. | Disabling its sandbox guard changes the security claim. |

Keep upstream inspection deferred, frozen main/installer/workflow scope, the existing application IDs and sixteen catalogs, package 0.1.144 and all `imp_update.txt` security contracts. This maintenance subset does not close any incomplete parent native/release phase.
