# Portable engine-install fixture verification — 3 December 2026

Phase 5g corrects three test fixtures on `release/0.1.145`. It follows published Phase 5f `f63550aa2a4348cad989360ea8e08882cb2d80fa`, tree `0908b7831387ae7a8cd2555f7efd3a60208bb956`. Package version remains 0.1.144. This test-only subset does not complete the parent verification, native browser or release phases.

## Reproduced problems and corrections

The registry and engine-install suites deliberately confine PATH to a private fake bin. Their real subprocess fixtures use an `/usr/bin/env node` shebang, but the private bin contained no Node interpreter. On the isolated executor this failed before exercising the intended npm-install behavior. Each POSIX fixture now symlinks exactly `process.execPath` as `node` inside its private bin. It does not append an ambient executable directory or change production discovery. The engine-install helper returns from its existing Windows script branch before creating the POSIX symlink; no Windows symlink privilege or new skip was introduced.

The Linux postinstall traversal fixture assumed the parent of the temporary directory was `/`. Under a nested TMPDIR it constructed a nonexistent target, so `realpath -e` correctly refused before the expected outside-/tmp diagnostic. The fixture now constructs unresolved relative traversal from the canonical temporary directory to the canonical existing checkout. An independent realpath equality assertion proves the target exists before invoking the unchanged privileged script. Literal traversal survives until the script resolves it, and the test still requires refusal with the original boundary diagnostic. The checkout must be outside `/tmp` for this existing outside-root scenario; both executed layouts satisfy that premise.

No production install/remove, provider registry, executable lookup, process cleanup, argument or credential policy changed. All assertions, test counts and timeouts remain intact, including fixed npm argv, app-owned prefix, workspace-secret refusal, install coalescing, missing/broken commands, failure/retry, hung and TERM-resistant subprocesses, uncertain-stop reporting, and directory/executable/symlink/hard-link/AppArmor guards.

## Executed checks and review

| Execution | Actual outcome |
| --- | --- |
| Baseline registry and installer suites, normal `/tmp` | 63 passed, two failed, zero skipped; exit 1. Both failures lacked the fake npm interpreter. |
| Baseline installer suite, nested private TMPDIR | 31 passed, one failed, zero skipped; exit 1. The traversal target did not exist. |
| Baseline complete engine-install suite | Eight passed, eight failed, zero skipped; exit 1. All eight failures required the fake npm subprocess. |
| Corrected complete three-suite run, normal `/tmp` | 81 passed, zero failed/skipped; exit 0. |
| Corrected complete three-suite run, nested private TMPDIR | 81 passed, zero failed/skipped; exit 0. |
| Independent adversarial review and re-review | Clear for the exact hashes below. Coordinator review required canonicalizing the checkout oracle before the final runs; two subsequent independent reviews checked the final diff and caller/guard behavior. |

The 81 cases comprise 33 registry, 32 installer and 16 engine-install cases. Counts from separate runs overlap and must not be added into a unique-test total. The complete command was:

```sh
pnpm exec vitest run server/harness/registry.test.ts scripts/linux-after-install.test.mjs server/engine-install.test.ts
```

Actual invocations also used verbose and JSON reporters with explicit private output paths. Both runs had credential-free environments, fresh private HOME/XDG paths, exact Node 24.22.2/pnpm 10.33.0, a verified private Corepack cache and a 4096 MiB Node heap. One used ordinary `/tmp`; the other used a fresh child directory for TMPDIR/TMP/TEMP. No CI flag, timeout increase, automatic retry or live app/account/profile was used. Command metadata, complete raw logs, assertion JSON and baseline failures remain in `/workspaces/.openbot-verification/restart-1950-audit/phase5g-build-20261203`.

| Reviewed source | SHA-256 |
| --- | --- |
| `server/harness/registry.test.ts` | `4f8e2798a873325bc60a1a547243ce0ff92e90b40f9e32248570339870b28c39` |
| `server/engine-install.test.ts` | `cf57001f9f0070021d601fb2129633f4e23ff6c84a6880efb483b8446a8a846b` |
| `scripts/linux-after-install.test.mjs` | `f6276e8f380f40c18fa61dc4d730655d04933a5cc6c62d2d6b29d9de4b01990e` |

Independent review verified every recorded assertion result and byte-compared seven production files against the immutable Phase 5f snapshot: `build/linux-after-install.sh`, `build/linux-after-remove.sh`, `server/engine-install.ts`, `server/env-path.ts`, `server/harness/registry.ts`, `server/credential-env.ts` and `server/procs.ts`. These focused checks use functional synthetic npm subprocesses; they do not claim a real vendor package install, native browser readiness or Windows execution.

## Complete test chain and remaining gates

The unchanged full `pnpm test` is independently running on an immutable published Phase 5f snapshot at `/workspaces/.openbot-verification/restart-1950-tests/run-f011b5ad92434756bd85df0dcebd7691`. It does not include these Phase 5g corrections. It has no terminal result as of this record; observed assertion and setup failures remain failures. In particular, the group-local-VM suite's failed setup leaves 46 cases unexecuted, rather than establishing 46 legitimate capability skips. A later final result must retain that distinction. Early Vitest failure prevents the later broker/Electron/packaged-server stages of the chained command from running; separate passing commands cannot make that chain green.

Historical interrupted/lost runs remain incomplete. Additional UI, routing, coordination, setup and removed-hosting fixture failures require individual diagnosis. Phase 5g does not dismiss them as environmental, restore prohibited hosted behavior, or claim a complete-suite pass. Native prerequisite qualification continues separately with real disposable browsers; nine compatibility failures from the prior 111/120 native diagnostic run remain retained. No concrete production provider, image layer 8, native installation/package activation, version bump or release publication follows from this phase.

| Limitation name | Severity | Solvable or not | Description | Potential solution | Potential bypass and consequences |
| --- | --- | --- | --- | --- | --- |
| Complete test chain | High | In progress; unresolved failures remain | The full pipeline has not completed successfully and uses the separate immutable Phase 5f source. | Retain its exact exit/setup traces, diagnose failures individually and rerun corrected applicable checks. | Counting focused passes or setup-skipped cases as a green full run would falsify coverage. |
| Native compatibility | Critical | Further implementation and qualification required | Real native diagnostics retain cookie scope, isolated-world, transport, storage-context and export/flush failures. Production native/provider/package activation remains gated. | Complete safe native-state injection and real Vault/browser/egress/lifecycle acceptance before activation. | Broader CDP, page-world injection, fake readiness or ignored flush failures would violate the security contract. |
| Platform runners | High | Requires suitable runners/devices | Linux execution and Windows branch review do not qualify Windows/macOS packages or Android viewing. | Execute retained complete platform tests in the intended environment. | Mocked or injected platform behavior cannot establish native platform readiness. |
| Restart and disk constraints | High | Partly manageable | Codespace restarts remove disposable processes/assets; workspace free space is limited. | Keep private bounded evidence/cache on persistent storage and bulk data in disposable storage; verify fresh identities after restart. | Reusing stale PIDs, dropping failures or deleting unrelated data would invalidate safety and evidence. |

No upstream inspection/synchronization, frozen branch/workflow change, application-ID migration, extra locale or deferred feature was included. The user's unrelated `fast.txt` edit is excluded from publication.
