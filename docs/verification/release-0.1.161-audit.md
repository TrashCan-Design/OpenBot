# OpenBot 0.1.161 release audit, 31 December 2026 UTC

This review covers the pending release branch against `release/0.1.160` and the changes since local commit `14d756d2f`. It combines code review, automated checks and temporary Linux fixtures. The [daily upstream review](../upstream-sync.md) records the separate upstream comparison. No production data, live servers or external destinations were used for mutation tests.

## What changed during the audit

| Area | Finding and correction | Evidence |
| --- | --- | --- |
| Browser observation | Fixed columns lost sparse fields, including checked and visible state. Compact rows now use the actual keys up to a bounded width, retain indentation levels and leave wider inputs alone. | Round-trip checks on sparse elements, screenshot preservation and nested Markdown. |
| Browser input | A desktop read could let an invalid element reference through. The gateway now checks the assigned window's current element tokens even with desktop access. Structured controls take precedence over Markdown. | The new gateway test failed on a disabled button before the fix. It now permits the enabled button once and refuses reuse or mixed coordinates. |
| AGY actions | Custom programs did not consult their final authorization and preparation callbacks. The service checks cancellation, permission and the dispatch record before starting the program, then rechecks authority before accepting a receipt. | A local test program ran with a negative authorization result before the fix. Revocation, cancellation and a failed record write now prevent it from running. |
| Desktop speech | A native stop error could leave the session busy and its 60-second timer alive. The session now clears its state before stopping capture. | Reproduced the stale busy flag on quit. The regression test now checks the flag as well as shortcut release. |
| Recovery | Status and planning assumed a prior verification directory and catalog. A new checkout now reports missing evidence and checks disk space on the parent volume before any restore. | The recovery tests check both missing and retained state, pin validation and disk reserve refusal. |
| Release checks | A relaunch test evaluated unrelated speech setup, a VPS test was missing from locale selection and three files exceeded the size limits. | Narrowed the test to the handler, included the VPS test and extracted UI, desktop and rollback logic without raising limits. |

## Timing and token measurements

On a four-core Linux host under concurrent test load, the isolated fake-engine fixture became ready in 10.194 seconds. Three direct turns settled in 1,256 ms, 229 ms and 232 ms. The transcript contained all three messages and the corresponding replies. The ledger had three entries.

The first turn reported 17,755 stable prompt bytes and 3,685 bytes of changing context. Each warm turn reported the stable prompt unchanged and zero additional context bytes. The largest prompt sections were routines (3,367 bytes), reply habits (2,855), credentials (2,588) and coordination (2,456). Retain checks on these sections when tuning the prompt. These byte counts and fake-engine timings cannot predict provider billing or network latency.

For the synthetic page in `server/browser-compact.test.ts`, vary the number of buttons, keep `token-<index>` handles and encode only the text block with tiktoken's `o200k_base` encoding.

| Buttons | Original JSON | Previous compact output | Current output |
| ---: | ---: | ---: | ---: |
| 40 | 1,463 | 1,001 | 872 |
| 400 | 14,423 | 9,641 | 8,432 |
| 3,000 | 116,023 | 80,041 | 71,032 |

With snapshot-style `s00000001:<index>` tokens and the index first in each row, 400 buttons took 15,623 tokens as JSON, 10,841 with the previous compact output and 9,232 with the current output. The median of 60 local formatting calls was 1.28 ms for this case, up from 0.99 ms. The 3,000-button case took 8.45 ms, down from 16.49 ms. These are individual synthetic runs. The savings apply only to the tool result and vary with the page. Screenshots, other messages and provider framing are excluded.

The one-turn spoken reply instruction uses 68 tokens with `o200k_base`. Ordinary dictation and typing omit it. The [speech guide](local-voice.md) covers hands-free operation and the separate offline model checks.

## Verification scope

All 133 retained or added `*.test.ts` and `*.test.mjs` files changed since `release/0.1.160` were exercised. The recovery file runs under Node separately. The broader Vitest run was interrupted. For the table below, a file counts once using its latest completed file result across the broad log and the focused runs. A skipped case is excluded from the pass count. The report does not claim a complete rerun of the repository.

| Check | Result |
| --- | --- |
| Vitest across 547 files | 14,646 passed, 65 skipped after focused reruns |
| Electron Node suite | 1,611 passed, 14 skipped. The subsequent speech cleanup rerun passed all 116 selected checks. |
| Android | 974 core tests passed. Of 1,302 app tests, one shared-folder dialog test timed out. All six tests in its class passed on rerun with the original timeout. |
| Rust AGY | 30 local checks passed. The separately invoked Main-to-Second socket test also passed. |
| Deployment, recovery and speech | 60 deployment checks, 31 Node recovery checks and 10 Python speech checks passed. |
| Connector broker | 102 tests passed. |
| Build and policy | Frozen lockfile resolution, TypeScript, eval types, lint, 16 locale catalogs, contrast, Electron syntax, client build, server build and isolated packaged-server smoke passed. |

The Vitest checks included 1,131 settings, permissions and execution cases and 386 context, budget and usage cases. These overlap the file totals. The impacted end-to-end run covered queues, task pins, delegation, laptop routing, pairing, privacy, admin activity, live-call fixtures, VM readiness, updates, handover and recovery. Earlier release commits were also checked for schedules, owner devices, folder grants, the desktop companion and message handling.

Three cases from the browser and custom-action suites failed in a process started before their fixes. A new process passed all three files, including an 18-file follow-up with 405 passes and five skips. The desktop pin fixture timed out during a server restart and its next case lost a socket. A per-fixture Node compile cache reduced the ten-test run from 192 to 108 seconds under varying load. All ten passed. The two-boot case finished in nine seconds with its existing 20-second limit. The VPS preview suite passed all 87 checks with Pillow in a temporary environment.

The packaged server ran outside the checkout without installed dependencies. The smoke probe checked all 13 proxy paths, MCP and CLI replies, backup export, container child shutdown, desktop restarts and the enterprise layer. The client build reported a 9.51 MB minified entry bundle (2.62 MB gzip) and Rollup warnings about dependency annotations. The bundle size warrants profiling on slower devices.

The checks used temporary data, fake engines, test transports and local services. Physical Windows and Android audio, live provider latency and cost, external actions, production deployment, opt-in browser testing and platform-specific skips remain outside this run. No installer was published or rebuilt during this audit.
