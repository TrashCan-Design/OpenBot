# Named-profile Vault export and private byte transport — 4 December 2026

This is a completed library/transport subset of the authorized Dual-Engine work. The normal Qutebrowser profile has a named browser context, so the earlier default-context-only exporter could not export its login localStorage or delete seeded stale logout state. The optional verified profile scope now authorizes that exact context without widening legacy default-context export or Obscura privileges. Production native provider wiring remains absent. Package remains0.1.144; image layer remains7; release qualification stays open.

## Behavior and security boundaries

The scoped exporter captures recipient/target/context scalars and the original bound synchronous validator before awaiting/queueing. It checks canonical bot/data-directory authority before CDP, serializes the whole canonical recipient transaction, proves exact page/attached target and browser context around sensitive replies, counts all pages before applying the context filter, and refuses missing/duplicate/malformed/foreign identities. Reachable empty storage deletes stale origin state; unreadable or moved origins remain unknown. Acquired sessions detach on the original captured connection even after revocation. Fatal identity/detach failures leave the previous Vault unchanged.

After the private temporary file closes, asynchronous inventory/endpoint proof precedes the final synchronous assertion and atomic rename dispatch. Already-dispatched rename cannot be rolled back; provider/runtime barriers and post-export generation checks remain required. Cookie records explicitly carrying browserContextId are newly refused in both modes; existing prefix/public-suffix/path/session/security/partition and encryption validation remains. The public validateBrowserAuthVault helper reuses that strict parser and copies untrusted records; consumers must still enforce their serialized byte limit and own physical authority.

The private CDP transport accepts only a previously authenticated owned Duplex and exact endpoint identity. It does not discover endpoints, spawn processes, allocate guest ports, connect to arbitrary hosts or follow redirects. Flattened sessionId stays on the envelope; legal detach method arguments remain valid. Raw export is Qutebrowser-only; the Obscura factory returns only the existing restricted hydration capability. No broader CDP/model authority, page-world fallback or global Cookie header was added.

Transport uncertainty, cancellation, malformed replies and absolute deadlines invalidate the original generation, destroy its channel, reject pending/future work and run captured bounded owned cleanup once. Definitive method refusal is distinct. Outgoing size/buffering/pending admission is bounded, including reentrant serialization and authority callbacks; final admission refuses the unsent outer call without replay. Literal/encoded dot-path aliases are rejected before upgrade. Actual child stdio uses typed stream adapters rather than casts that silence the test error.

## Review and executed checks

Independent review and correction cycles found/fixed the original validator-receiver binding, post-temp identity gap, response-lost attach generation reuse, reentrant pending capacity, path normalization and Node stdio typing defects. Root independently reviewed the corrected subagent transport; a separate subagent re-reviewed the root public-validator delta and proved its inverse edit restores the previously clear exact source/test hashes. No tests, ratchet thresholds, policy methods, assertions or skip rules were weakened.

| Check | Actual result | Evidence limit |
| --- | --- | --- |
| Vault/host/orchestration plus two ratchets |5 files,162passed,0failed/skipped,exit0; includes83Vault,54host,23orchestration | Complete focused execution, not whole-suite/native proof |
| Private transport peer/actual child |52passed,0failed/skipped,exit0; lint0 | Real socket/stdio protocol cases; deterministic peer is not a real browser |
| Stable server typecheck |exit0, unchanged reviewed hashes before/after | Compilation, not runtime qualification |
| Actual private Qute transport a19a021b |12/12,exit0; guest/cleanup0,gone/source unchanged | Actual hardened guest→exec→socat and scoped library export, no production provider |
| Actual ordinary native transfer3c43a87a |19/20,aggregatefailed | Scoped Qute export/login/seeded-empty logout passed; strict typed native getter hostOnly stillfails |
| Actual lost attachment2c3c0e43 |5/5,exit0,cleanup0/gone | Deliberate successful attachment reply loss invalidates original connection; no later RPC or Vault/temp commit |
| Patched private NSSu4/Qt TLS8dbc2f88 |17/17,exit0,cleanup0/gone | Private overlay only; installed image remains unqualified |

The final combined seven-file run executed **221/221 passed,zero failures/skips,exit0**, including both reviewed components, actual host/orchestration regressions and all three relevant ratchets. This is one complete focused run, not a successful full pnpm test.

Earlier native failures remain preserved:13/16 and13/18 ordinary attempts, the harness detach-parameter error,11/12 transport dependency-path assertion, and strict typed-getter failure. Correcting the signed libwrap manifest path to its real usr/lib location preserved all behavior assertions. Native private ACL preparation removed inherited default ACL only on exclusively owned new directories; global ACLs were not modified. Actual false flush acknowledgement under directory EACCES was rejected by inode/full-readback checks; a later healthy flush passed. These fixture results support continued safe adapter work, not full native product acceptance.

Exact reviewed source SHA256: auth-vault.ts8e14549c7d3851a742403a20ae3a7da27e744549317e2482de3f99a33950e726; its test5dbccba5503cca0f0b54f60db35c9c87fcba54e859f4277e0e0db003541e1b9a; private transport1077311c2a19d8ef9f6692ad14416ed32faf5a6d21e352061e5f29b833e8d9b7; transport testd605e36e175de0e256b817068b066abfb4f05e6ca9fe2fbc77a32aa2dc0e0463. Frozen scope amendment SHA54211390fc9d2bae7cad85661500c96a888c25fb96213f48212bec778c79e934.

Durable raw/command/review evidence is retained under recovery-20261204-coordinator, recovery-20261204-transport-fix and recovery-20261204-native in the private verification workspace. The [executor recovery record](codespaces-recovery-2026-12-04.md) and linked complete master handoffs carry broader failures/limitations. Temporary fixture addresses and paths are dated; recreate disposable profiles and keep live user data untouched.

## Reproduction and unfinished work

Run pnpm exec vitest run with server/browser/auth-vault.test.ts, server/browser-dual-transport.test.ts, server/host/browser.test.ts, server/host/dual-browser.test.ts and the file-size/index-route/verification-docs tests. Use NODE_OPTIONS=--max-old-space-size=4096 for typecheck; normal publication lint/typecheck/i18n hooks remain required. The current immutable4139 full pnpm test is separate, already failing and still incomplete; later && stages cannot be inferred passed.

The actual Obscura native MCP protocol differs from agent_browser_* and needs a complete typed bridge. A secure persisted-state adapter is separately under construction; it is not included as a fake ready provider here. Concrete production provider/authority, guest profiles/ephemeral ports/private tunnel launch/teardown, pinned install/update/image8, complete native manifest/license staging and platform smoke, actual Android/noVNC and Windows shutdown qualification remain unfinished. No ambient PATH substitution, invented engine flag, unsafe isolation/egress bypass, version/release change or upstream synchronization is authorized.
