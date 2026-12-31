# Scheduled room edits and execution history

These checks used the local 0.1.161 source based on `398afb3a0`, disposable homes and synthetic providers. The [owner instructions](../plans/always-on-openbot.md#editing-a-scheduled-room-message) cover the web and Android controls.

## Scheduled delivery

```sh
pnpm exec vitest run server/routes/room-schedules.test.ts server/room-schedules.e2e.test.ts server/routes/owner-devices.e2e.test.ts src/components/RoomMessageSchedule.test.ts
OMB_UI_E2E=1 pnpm exec vitest run scripts/testing/room-schedule-ui.e2e.test.ts
```

The room fixture scheduled a post, changed and restored the roster, reconfirmed the post, and edited it while a second thread was active. The original conversation received exactly one user post with the revised text and original send ID. The other thread remained empty until a separate ordinary send. A second admin, a client without admin access, an edit in another thread and a stale revision all failed.

The route tests also changed a bot's permissions, delayed an edit until delivery and simulated a failed disk write. A permission change required a new review. An edit could neither replace a delivered post nor requeue an uncertain one. Storage failure preserved the prior schedule. The renderer tests exercised editing independently of a composer draft and compatibility with servers that omit the editing capability.

The [browser harness](chat-ui.md) opened a room on a disposable paired server. At 360 × 720, the test changed a post to include a long unbroken word and checked the review and saved views for horizontal overflow. The first launch timed out while Vite loaded. The saved test waits for the room by ID. It passed and read back one pending post with the new text, a new revision, the same ID and the exact original timestamp including seconds and milliseconds.

## Owner history

```sh
pnpm exec vitest run server/execution/ src/components/ServerExecutionSettings.dom.test.ts
```

The paired server fixture in `server/execution/main.e2e.test.ts` refused unpaired checks and refused a check on a queued turn. After the fake provider finished, the owner requested a public GitHub branch comparison. The fixture blocks external traffic. A fresh history request returned the unknown observation with the original completed state. The response omitted the private thread ID.

The branch tests in `server/execution/branch-check.test.ts` simulated matching and different tips, an unrelated reference, malformed data, size limits, network failures, owner revocation and maintenance during a lookup. Checks never released the original hold. The store tests in `server/execution/job-store.test.ts` reopened a temporary database, verified the latest five checks, and expired their parent history. They also verified that the five most recent VPS action results survived a restart and a manual release without turning a missing result into a success.

## Isolated chat

The foreground terminal ran `node --experimental-strip-types scripts/control-omb.ts launch`. These values identify this run only. Use the new launcher's URL and the new bot's ID when repeating it.

```sh
url=http://127.0.0.1:21267
pnpm --silent control:omb doctor --url "$url"
pnpm --silent control:omb new-bot --name OwnerFeatures --url "$url"
bot=838530e9-ce7a-43dc-917e-5fb2e659394f
pnpm --silent control:omb send --bot "$bot" --text "hello" --url "$url"
pnpm --silent control:omb wait --bot "$bot" --timeout 45 --url "$url"
pnpm --silent control:omb messages --bot "$bot" --limit 10 --url "$url"
```

Doctor reported `openbot`. The transcript contained `hello` and `hello from fake claude`. The wait returned `settled` and `idle` with zero queued, running or waiting nodes. The local evidence directory was `/tmp/openbot-owner-final-i8zjNOrO` with `wait.json` and `messages.json`. The server logged to `/tmp/openmausbot-verification-evidence/server-1798615655392-230045.log`. After Ctrl-C the launcher exited successfully and `/tmp/openmausbot-verify-data-PBZ7C5` was gone.

## Android

From the Android project, run the [unit suites and both build variants](../../android/README.md#build-and-test). The mock server returned HTTP 503 with `Retry-After: 0`. The client sent the owner-confirmed request once. The tests also covered changes to the active owner, history pagination, missing capabilities on older hosts and conflicting revisions.

The initial app run failed to reach the branch confirmation in the new history test. With five desktop receipts, the test needed to scroll both settings and history. On a 360 × 640 Robolectric display the dialog also failed to settle until it used the app's existing private dialog bounds. The focused Gradle rerun displayed the confirmation and the matching result. The interrupted task stayed held.

Both local APKs passed v2 signature verification with Android Debug. The SHA-256 digests apply only to these builds.

| Variant | SHA-256 |
| --- | --- |
| Debug | `b02c531db7210e350de5d6869e878edeff43ee9cca77a51f1a20f133078f55e8` |
| Preview | `b443dfb598a865357caa922b413d00bd6640ddfea4c7262d50012c822e28d8b0` |

## Build and regression results

These selections overlap.

| Check | Result |
| --- | --- |
| Integrated schedule, linked device, history and renderer checks | 100 passed in eight files |
| Android | 969 core and 1,292 app tests passed with zero skips. Both APKs built. No emulator or physical device was used. |
| Execution, ownership, migration, routing and calendar checks | 198 passed in 23 files |
| Web controls and language checks | 103 passed, three existing todos. The vocabulary scan passed with a 90-second timeout after exceeding 20 seconds during compilation. |
| Electron | 1,591 passed, 15 platform skips. The focused run passed 39 execution, pairing and workspace move tests. |
| CI scope, workflow, release packaging, verification references, source size and routing | 233 passed after correcting three test paths in this record |
| Lint and translations | Lint passed and all 16 web catalogs validated |
| Production and packaged server | Both TypeScript checks, Vite and eight packaged-server smoke checks passed. Rollup warned about Zod annotations and bundle sizes. |

The GitHub checks used synthetic data and offline responses. The tests did not contact a real repository or change a remote branch. This selection does not cover the full monorepo, physical Android or Windows devices, a production migration or two-server installation and rollback.
