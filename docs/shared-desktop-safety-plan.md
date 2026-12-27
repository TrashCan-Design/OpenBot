# Shared desktop safety and recovery

Use [Shared VPS Desktop](verification/shared-vps-desktop.md) for the current
verification procedure and [VPS setup](byo-vps.md) for deployment. The
[release handoff](../handoff.txt) records the evidence for 0.1.159.

- One installation owns the shared container on its default alias. The first
  VPS selection defaults to shared. Keep existing per-bot assignments and
  SSH overrides. A named native profile may own a different guest and
  control key. Deleting one member must leave shared resources intact.
- The server admits and journals writes. A connection loss leaves the outcome
  unknown until the matching reply or verified recovery. Never replay the
  write. Keep observer reads separate and require fresh evidence for input.
- Keep the viewer bound to a single lease, session, task and generation.
  Cancel hidden requests and close the exact viewer on handback. A stale
  callback must leave the replacement intact. Pausing preview polling clears
  the refresh indicator.
- Reset stops and starts the same inspected container. Explain potential
  loss of unsaved work. For an outdated image, recovery confirms a stop
  only. Replacing the container for an update can erase
  files and needs separate confirmation. Fail closed on uncertain identity.
- The lock covers managed operations in one installation. A separate SSH
  user or another installation can still affect the guest. Application work
  can continue after input was acknowledged or a viewer was closed.

## Implemented files

| Area | Files |
| --- | --- |
| Trusted execution, recovery journal and SSH lifecycle adapter | `server/shared-vps-gateway.ts`, `server/shared-vps-journal.ts`, `server/shared-vps-host.ts` |
| Capability-only agent transport | `server/shared-vps-proxy.ts`, `server/vps-container-mcp.ts`, `server/mcp-bridge.ts` |
| Ownership, queue, viewer drain and HTTP integration | `server/shared-vps-seat.ts`, `server/shared-vps.ts`, `server/routes/desktop-viewer.ts`, `server/index.ts` |
| One UI lease, cancellation, queue position and recovery confirmation | `src/components/computer-takeover.ts`, `src/components/SharedVpsDesktopControls.tsx`, `src/components/ComputerPanel.tsx` |
| Failed credential publication and session rollback | `server/headless/connect.ts` |
| Pending-call uncertainty and strict schema compatibility | `server/drivers/chat-mcp-tools.ts`, `server/mcp-schema-validator.ts` |
| OpenCode same-folder process isolation | `server/drivers/acp/core.ts`, `server/drivers/acp/host.ts` |
| Existing workflow safety gate | `.github/workflows/ci.yml`, `scripts/ci-workflow.test.ts` |
| New regression suites | `server/shared-vps-gateway.test.ts`, `server/shared-vps-host.test.ts`, `server/shared-vps-proxy.test.ts`, `server/mcp-schema-validator.test.ts`, `src/components/SharedVpsDesktopControls.test.ts` |
| Updated regression suites | `server/shared-vps-seat.test.ts`, `server/vps-routing.test.ts`, `server/mcp-bridge.test.ts`, `server/headless/connect.test.ts`, `server/routes/desktop-viewer.test.ts`, `server/drivers/chat-mcp-tools.test.ts`, `server/drivers/acp/host.test.ts`, `server/drivers/acp/shared-process.test.ts` |
| Verification and failure records | `docs/verification/shared-vps-desktop.md`, `docs/ci-failure-audit.md`, `docs/upstream-sync.md`, this file |

## Archive · November 2026 implementation checks

The results below describe the earlier implementation. Use the current
[verification record](../handoff.txt) for later work.

On Node v24.22.1/Linux, the combined focused safety, UI, routing, CI, documentation
and size-gate run passed 164 tests across 15 files. Later ownership/journal guard
changes passed 33/33. The Chat MCP suite passed 82 and skipped three real-tree
checks only after its environment capability probe failed. Its protocol fixtures
use an explicit known-leaf cleanup adapter; this does not certify production
process-tree cleanup. Three targeted OpenCode folder/pooling/admission fixtures
passed. The lifecycle/viewer integration run passed 81/81. Counts overlap.

Client and server TypeScript, lint and locale validation passed. The production
UI build passed with existing dependency annotation and chunk-size warnings.
The server bundle and isolated packaged-server smoke passed, including the
13 proxy paths. An initial parallel build attempt exited 137; sequential
checks passed. No EXE was built, and no actual GCP/Windows desktop was tested.
See `ci-failure-audit.md` for wider failures and the unchanged-base comparison.

The original review left real VM interruption, Windows SSH behavior and
process cleanup for platform qualification. Vendor hosting and Boat services
remained excluded. The default at that checkpoint was per-bot. See the
current selection behavior above.
