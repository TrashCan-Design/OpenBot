# Driver fixture contract verification — 3 December 2026

Phase 5e corrects inherited OpenAI-compatible and Cerebras fixture expectations. It changes only tests and evidence; driver runtime behavior, permissions, provider capabilities and dependency pins remain unchanged. Parent verification/release and native gates stay open; package version remains 0.1.144.

## Corrected contracts

Permission-card assertions now use the canonical mcp__server__tool identity emitted by the actual permission gate. Legacy model-facing names, display titles, denial arrays and safety-floor decision-log names remain unchanged where those are the actual contract. Session grants remain bound to the bot/server/tool identity and retained assertions still distinguish unrelated tools, roommates and changed server configuration.

Transient HTTP429/500 and network failures now assert the existing three-attempt bound. Every observed retry retains the complete request body/tools/messages, causes no tool effect, and does not turn into an unsupported-tools downgrade. Existing tests refusing replay after partial streamed output or an answered question remain in place.

Both Cerebras models now exercise the required text-only contract. Unadvertised browser/computer calls are refused, start no MCP process, create no permission card/effect, return errors and permit the subsequent model response. Input images are omitted, browser/computer/image capabilities remain false. A separate allowed custom-MCP screenshot case verifies omission and continuation with exactly one actual fixture effect and no replay. Positive image coverage for other providers is retained. No vision/browser capability was enabled for Cerebras or Groq.

These are complete executable driver/protocol tests using actual HTTP, stdio MCP and permission machinery against controlled synthetic peers, not real model/network/browser acceptance. No dummy product implementation, skipped failure or fabricated readiness result was added.

## Executed checks and independent review

| Check | Actual result |
| --- | --- |
| Builder final two suites | 2 files, 130 passed, zero failures/skips, exit0 |
| Main-checkout final two suites | 2 files, 130 passed, zero failures/skips, exit0 |
| Unchanged related permission/safety coverage | 6 files, 658 passed; separate E2E startup failure described below |
| Only failed unchanged isolated-server E2E rerun after owner correction | 1 file, 1 passed, zero failures/skips, exit0 |
| Focused lint and diff check | Passed |
| Independent read-only caller/fixture review | Clear on exact transferred hashes |
| Complete pnpm test chain | Not passed; earlier run ended without a final summary or recoverable exit |
| Real model/native/platform verification | Not established by these tests |

The earlier related run returned1 because server/safety-floor.e2e.test.ts could not start the server: concurrently added viewer helper initially used constructor parameter properties unsupported by Node24 strip-only execution. The viewer owner fixed that startup defect; it is not hidden or counted retroactively as a passing combined run. Only that failed E2E was rerun and passed. It launched real disposable servers, exercised permission/broker/safety settings, restart persistence, denial notices and redacted broadcasts, then cleaned up. Its fake parked engine does not prove real-model behavior.

Reviewed/transferred SHA256: tools fixture f6609e344cf22e2e708882abb4d5ecf2927b72dddb3849245c3c259d6a7ca0e2; safety fixture fe93d5ce65194131f0fcab066edea089e64dce7b28858c0e1757cfeb4f3daeba. No runtime source changed for this phase.

Evidence under /tmp/openbot-resume-evidence/: driver-fixtures-resume-summary.txt, driver-fixtures-resume-focused-final.log, driver-fixtures-root-final.log, driver-fixtures-resume-permission-safety.log, driver-fixtures-resume-safety-e2e-rerun.log, driver-fixtures-resume-lint-final.log, driver-fixtures-readonly-review.md. Retained successful E2E server log /tmp/openmausbot-verification-evidence/server-1796301912998-130513.log records private loopback startup/restart at21669. Temporary URLs/logs are dated evidence, not reusable resources.

## Remaining work and limitations

| Limitation name | Severity | Solvable or not | Description of limitation | Potential solution | Potential bypass and its consequences |
| --- | --- | --- | --- | --- | --- |
| Incomplete full-chain evidence | High for release qualification | Solvable with complete durable execution and failure correction | Prior monolithic run ended without summary/exit; retained API/delta/coordination failures remain. | Run an immutable source snapshot through the complete pipeline with durable status and diagnose every failure. | Focused passing suites cannot turn that incomplete chain green. |
| Real-model/browser/platform acceptance | High | Requires appropriate actual fixtures | Synthetic protocol tests establish driver boundaries, not actual hosted-model or native browser/platform behavior. | Execute complete corresponding native/platform tests in disposable suitable environments. | Enabling banned provider vision, replacing real assertions with synthetic results or calling mocks native proof violates the contract. |
| Temporary evidence lifetime | Medium | Solvable | Raw logs may expire with this Codespace. | Preserve command/result identities in reviewed committed reports and appropriate retained artifacts. | Old log paths do not establish fresh state or future availability. |

Preserve upstream deferral, frozen main/installer/package-win scope, version/application IDs/locales, production safety and all native prerequisite gates. Publish this independent subset separately from runtime viewer fixes; do not label full Phase5 complete.
