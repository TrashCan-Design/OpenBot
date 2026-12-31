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
