# OpenBot 0.1.162 verification, 31 December 2026 UTC

The audit started at `9a88255ca1` on Linux. All conversations ran in disposable verification servers. The local speech models were the existing prepared copies.

## Voice and chat

Bella synthesized “The blue train arrives at nine tomorrow.” A test input stream delivered the waveform as stereo 48 kHz audio in 100 ms blocks to the production Python worker. TinyASR produced several interim hypotheses, then finalized “The blue train arrives at 9 tomorrow.” after 30 quiet blocks. The interim text included “9:10.” and was never sent.

The test used `launchVerificationServer` with `scripted: true`, then `new-bot --name Listener`. For each turn it issued two identical POSTs to `/api/bots/<bot>/messages` with one send ID, followed by `wait --bot <bot> --task <task> --timeout 30` and `messages --bot <bot> --task <task>`. Each command used the launcher's isolated URL. The server log for this run was `/tmp/openmausbot-verification-evidence/server-1798728720123-101495.log`.

| Send | Server evidence |
| --- | --- |
| Recognized speech with `voiceReply: true` | Both responses returned HTTP 202 and message ID `406931f7-c09f-4655-96bd-88ffcaf0734c`. The turn settled as completed. The only terminal answer was “- Your train is confirmed for nine tomorrow.” |
| “Was it blue?” without a voice flag | Both responses returned HTTP 202 and message ID `59b1034d-ab02-4258-a924-e81ffa8801e5`. The turn settled as completed with “Ordinary reply.” |

The scripted engine received the spoken summary instruction only on the first turn. The terminal reply referenced the originating message. Bella generated 81,400 finite audio samples at 24 kHz after removing the list marker. The browser test separately sent two dictated phrases through the real composer in Chrome, stopped capture on Send and ignored late updates.

Run the deterministic server and UI checks with `pnpm exec vitest run server/local-voice.e2e.test.ts src/lib/use-local-speech.test.ts src/components/Composer.simple.test.ts scripts/testing/dictation.e2e.test.ts`. The Chrome fixture requires a browser installation. The [local speech recipe](local-voice.md) covers physical device checks.

## Recorder

A synthetic corpus of 100 JSONL files contained 1,000 episodes per file with three shell steps each. Its 123,900,000 bytes contained no frames. With a 128 MiB V8 old-space setting, rebuilding missing statistics counted 100,000 episodes and 300,000 steps in 4.79 seconds. A fresh storage instance read status 100 times in 66 ms total. Appending one episode and streaming a gzip tar export produced 100,001 extracted JSONL lines. These measurements describe this host under concurrent load.

The recorder tests separately covered frame deduplication, permission denials followed by retries, sensitive tool failures, credentials in URLs and shell assignments, and interrupted appends. An incomplete tail is preserved in a private `.partial` file outside the exported corpus. A complete record missing only its final newline remains in the JSONL file.

## Other checks

- The speech worker now drains queued microphone blocks on a manual stop. A five-block regression case produced no audio before the change. All ten Python tests passed with offline inference enabled.
- The desktop composer retracts a partial transcript on an empty final result. A late Finish error cannot cancel a new session. Playback waits up to five seconds for the chat to leave its busy state before listening again.
- A failed export destination cancels its response stream. Dismissing the file picker leaves the settings row usable without an error.
- The Android build requested Build Tools 36.0.0 by default while the workflows installed 37.0.0. Pinning 37.0.0 let the resource and asset tasks run offline with only that revision installed. The merged assets included the three TinyASR graphs, Kaldi and KittenTTS.
- Android passed 974 core tests and 1,302 app tests. A transient pairing error appeared before the retry button was ready. The screen now lets the active attempt deliver its error as it finishes. The shared-file dialog uses the same readiness value to start and guard a folder lookup, preventing a duplicate request. The generated-image tests use the main-thread test dispatcher and wait for the preview to become visible and enabled.
- The provider and tool-dispatch run passed 1,214 tests with one skipped. It covered Codex, Claude, OpenAI-compatible engines, Pi, Muse Code, ACP, the event bus and MCP dispatch.
- Static validation covered all 15 GitHub Actions workflows. Type checking, lint, the 16 locale catalogs, the file and route limits, and the production UI build passed. Vite reported a 9.52 MB main JavaScript chunk before gzip and 2.62 MB after gzip.
- The packaged server started in an isolated directory without repository dependencies. All 13 proxy paths resolved. The MCP client, command-line health checks, backup export, container shutdown and two desktop launches passed.
- Electron passed 1,612 tests with 15 skipped. The broker passed 102 tests. A separate 167-file batch passed 2,723 tests covering server routes, shared computers, permissions, saved steps and configuration. The 18-file regression run passed 77 tests with three existing items marked todo. These batches overlap other runs and should not be added together.

## Scope

The tests exercised real local inference with a simulated microphone and a scripted chat provider. Hardware audio routing, physical-device permissions, live paid providers, signed installers and a multi-gigabyte screenshot corpus remain outside this run. The workflow checks were local and did not trigger a release.

## Follow-up audit of release/0.1.162

The follow-up started at local commit `b29ac966a`, which includes the first audit fixes. Both the local and remote `release/0.1.161` refs remained at `38fcd7a36`. All locations below refer to the corrected source. Tests used temporary homes, synthetic records and fake providers. The review covered selected execution paths and regression suites in all seven requested trees. No critical finding was confirmed.

### High severity

| Location | Reproduction and impact | Change and evidence |
| --- | --- | --- |
| `server/index.ts` 6760–6764, 6899–6900 and `server/store.ts` 1177–1186 | Reject the SQLite update that saves success after a reply is marked terminal. The first write survived and the bot kept the next send queued even after the fault cleared. | Save the terminal flag, outcome and progress in one update. Log a redacted failure and continue settlement. The isolated trigger test in `server/local-voice.e2e.test.ts` leaves the failed reply without a terminal marker and completes the next send. It does not reconstruct the lost outcome. |
| `server/memory-journal.ts` 197–225 | An import treated a read failure as an empty journal and could replace all existing rows with the import. | Wait for pending appends, read once and propagate errors other than a missing file before the atomic replace. The unreadable-journal test leaves the existing path intact. |
| `server/redact.ts` 5–38 and `shared/redact.ts` 8–10 | A protocol record containing a name and value bypassed scrubbing for its siblings. Deep objects and cookie headers could reach diagnostic files shared with support. | Scrub all fields, omit uninspected objects and mask cookie values including repeated headers. Preserve the existing tool preview marker on repeated scrubbing. Tests in `server/redact.test.ts` and `server/drivers/native.test.ts` check synthetic secrets and preserved ordinary fields. Screenshots still contain their original pixels. |
| `server/routines.ts` 1258 and 1370–1377 | Make the run receipt unwritable as a pending approval times out. The rejected save skipped interruption and escaped the event callback as an unhandled rejection. | Interrupt the task or goal in the cleanup path and handle the rejected stop. The timed-out approval test observes one interrupt and one logged failure. |
| `electron/main.mjs` 172–173, 3234 and `electron/server-log.mjs` 4–28 | Make the log destination a directory. Node emits the open failure asynchronously, outside the synchronous exception handler, which could terminate the desktop. | Handle stream errors, reset the failed stream, reopen on the next write and close on shutdown. `electron/server-log.node-test.mjs` verifies recovery after the directory is removed. Messages during failure or backpressure can be lost. |

### Medium severity

| Location | Reproduction and impact | Change and evidence |
| --- | --- | --- |
| `server/memory-journal.ts` 203–221 | Retry an entry older than the latest 500 or send the same ID twice in one batch. Duplicates appeared in history. | Index the entire journal and add accepted IDs immediately. The 502-row regression preserves one copy per ID. |
| `src/lib/use-local-speech.ts` 5–10, 117–125 and `android/app/src/main/kotlin/com/openmausbot/companion/ui/LocalVoice.kt` 159–165 | Deliver a terminal reply before its failure flag. Both clients could read a failed reply aloud. | Wait for a known outcome, then speak only a successful reply. The composer and Android voice tests cover missing, failed and successful outcomes. |
| `server/workspace-backup-http.ts` 44–55, 97–109 and 193–198 | Preview a backup, then leave the server idle. The extracted files could remain on disk a day later. | Schedule expiry at the first deadline and defer deletion during an active operation. The simulated clock test removes the abandoned preview at one hour. |
| `tools/agy-server/src/jobs.rs` 142–218 | A cleanup pass over 10,000 receipts held the service lock across the directory scan. A concurrent lookup took about 3.7 seconds on this host. | Run the scan on the blocking pool and hold the lock for one job at a time. The same fixture lookup took about 3.3 ms. Timings depend on the host and workload. |
| `server/routes/trajectories.ts` 22–31, `server/trajectories/export.ts` 16–37 and `server/trajectories/storage.ts` 172–175, 225–236 | Start an export, then append to the same thread, create another thread and save a screenshot. The archive could include later data absent from its manifest. | Track pre-write sizes per download. Close the snapshot on completion or cancellation. Both HEAD and GET check storage before sending download headers. The extracted archive has only the original episode. |
| `server/trajectories/storage.ts` 88–128, 146–183 | Interrupt an append before the statistics update. The next export could have stale counts or end with a partial record. A JSON null cache also prevented startup of the recorder. | Mark pending writes, recover incomplete tails into private partial files and rebuild invalid or interrupted counters. Restart tests verify the first export before any new turn. |
| `server/trajectories/recorder.ts` 83–86 and `server/trajectories/storage.ts` 276–326 | Truncate the temporary steps of a 72-step turn to one complete step. The recorder reported 72 steps but saved 65. | Track expected UTF-8 bytes and verify the staged file and actual transfer length. Reject that turn, roll back its append and surface a storage failure. Previous and subsequent turns remain readable. Missing steps cannot be recovered. |
| `scripts/control-omb.ts` 300–370, 432–439 | Three rejected native browser configurations left three evidence log descriptors open. A synchronous spawn error also left the fixture home behind. | Validate before allocation, close the log in a finally block, remove failed homes and share concurrent shutdown work. The launcher test checks the temporary directory and Linux file descriptors after a forced spawn error. |

### Follow-up verification

A Linux fixture rebuilt 100,000 turns and 300,000 steps from 130,900,000 bytes with a 128 MiB JavaScript heap limit. Cancelling 20 exports mid-file left zero open descriptors under the fixture root. One concurrent append brought live storage to 100,001 turns while the extracted archive stayed at 100,000. Windows Node 24.22.2 under Wine 9 recovered a partial tail and exported 128 turns while a 129th was recorded. The Windows fixture used a reserved device name as the thread ID and Linux extracted the archive successfully.

The follow-up run passed 817 checks across 42 Vitest files with three existing to-do cases. The separate migration and authorization run passed 105 checks. Electron passed 1,613 tests and skipped 15. Android passed 974 core and 1,302 app tests with no skips. Rust passed 30 tests and the separate Main transport case. All ten Python speech and Windows pack tests passed with CPU inference enabled. Windows Node under Wine also passed the desktop log recovery test after explicit stream closure fixed a directory cleanup failure.

The fixes keep the existing owner and session checks, use the same routes and add no translated UI text. The file-size and route thresholds are unchanged. A simulated device, Wine and JVM tests cannot establish behavior on physical Android hardware or native Windows and macOS installations.
