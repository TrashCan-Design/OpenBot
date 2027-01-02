# Local speech on Windows and Android

Open a direct chat on a test installation connected to an [isolated fixture](README.md#launch). On Windows, click the arrow beside the waveform to choose a mode. The waveform starts the selected mode, turns blue during capture and responds to your microphone level. Click it again to stop. On Android, tap the microphone beside the draft.

* **Dictate** is the default. Speak in English and pause, then review or edit the draft before sending.
* **Voice mode** sends the final transcript after three consecutive seconds of silence. On Windows, end with “go ahead” to send sooner. The two words must be adjacent and end the utterance. They stay in the message. After playback finishes the microphone opens for the next turn. For each voice message the server asks the bot for one to three short English bullets, with the result first and a question only when a decision is needed. The app reads the matching final answer once. Click the waveform or tap Stop to end the loop. Canceling playback does not cancel the bot's work.
* On Android only, the microphone menu also offers **OpenAI Live · Online** with a separate disclosure.

Rooms support local dictation. For hands-free conversation, start in an idle direct chat with an empty composer. Existing drafts and attachments require manual sending. A new capture, changing chats, leaving the app, or starting a call cancels the pending playback. Waiting expires after three minutes. The original text stays in the conversation. Local capture and synthesis use the device CPU. Sending still transmits the text and any included attachments to the configured chat server and model. Local speech does not fall back to an online voice service.

## Windows x64

Install the current Windows x64 build and open Voice options. TinyASR, KittenTTS Nano, Bella, the embedded Python 3.12 interpreter and native libraries are included under `resources\local-voice`. No PowerShell setup, system Python, model download or internet connection is needed for local recognition and synthesis. The app ignores any earlier per-user speech environment. If capture fails, check Windows microphone access for desktop apps and the default recording device.

For an offline installation check, use a clean Windows test profile without Python. Disconnect the network, run the installer and verify that both local models load. From a source checkout, point the following test at the installed resources directory.

```powershell
$root = Join-Path $installDir 'resources\local-voice'
$env:VOICE_PACK = Join-Path $root 'models'
& "$root\python.exe" -I -B -u .\tools\local-voice\test_worker.py -v
```

Windows packaging runs `tools/local-voice/windows_pack.py` automatically. The build host needs Python 3.11 or newer. The first build caches pinned archives and models under `~/.cache/openbot/windows-speech` or `OPENBOT_VOICE_CACHE`. A complete cache works offline. Every build verifies the SHA-256 digests. For development without an installer, run `python tools/local-voice/windows_pack.py dist-native/local-voice` from the repository root with a fresh output directory.

## Android

Install the debug APK on a test phone and grant microphone permission on first use. The models and pronunciation data are in the APK. No phone-side Python setup or model download is needed.

For a source build use the Android project toolchain and Python 3.12 with venv. Run `./gradlew :app:assembleDebug` from `android`. The first build downloads the speech dependencies and models. Gradle caches the source data under `.gradle/speech-build` and stages offline assets under `.gradle/local-speech/voice`. To supply an environment that already has the packages in `tools/local-voice/requirements.txt`, set `OPENBOT_VOICE_PYTHON` to its Python executable. An offline build also needs the cached model files. Keep the ONNX assets uncompressed so Android can map them.

Android runs the networks through ONNX Runtime directly. Its English pronunciation dictionary is built with eSpeak NG and CMUdict. It spells unknown words and reads digits individually. Windows uses eSpeak NG at runtime. Names, acronyms and numbers may sound different on each platform.

## Signal and model settings

Windows tries the WASAPI default input at the device rate, averages up to two channels, and resamples to 16 kHz. The fallback uses the default mono input. Android requests mono PCM at 16 kHz. Both use 100 ms frames, a second-order 40 Hz high-pass, a 300 ms startup skip, 400 ms noise calibration, a gate at the larger of 0.007 and 2.5 times the median RMS, and 400 ms of pre-roll. Wait for calibration before speaking. On Windows the blue bars settle and start following the input level. Android displays Listening. Partial decoding runs at most once every 350 ms. Dictation stops at a 1.3-second pause, 15 seconds of buffered audio, or manual finish. Voice mode waits for 30 consecutive quiet frames. On Windows, four quiet frames trigger an early check for “go ahead”. Speech resuming before recognition finishes cancels that check. It decodes long speech in 15-second segments without sending at a segment boundary. The microphone has a 90-second safety limit. Silence without speech, a timeout, and manual stop cannot trigger an automatic send. The decoder trims quiet edges with 300 ms padding, normalizes to 0.08 RMS and limits peaks to 0.98.

[TinyASR](https://huggingface.co/istupakov/tinyasr-onnx) uses the en-ru-uk INT8 model with English selected. [KittenTTS Nano 0.8](https://huggingface.co/KittenML/kitten-tts-nano-0.8-fp32) uses Bella at speed 1.65 with the model's 0.8 voice multiplier and 24 kHz output. Sessions use four intra-op threads, one inter-op thread and full graph optimization. Speech cleanup drops fenced code, link destinations and list markers and bounds playback to 1,200 characters. The complete answer stays visible.

## Device checks

1. Use a fresh test profile and the fixture URL. Deny permission, try again, grant it, and test silence, immediate stop, disconnecting the mic, and a stereo input with a signal on only one channel.
2. Start with an existing draft. Check that partials replace each other, the final phrase appears once, and a pause in Dictate mode never sends the message. Test short phrases, background noise and the capture limit.
3. Select Voice with an empty draft. Speak a question with a two-second pause in the middle. Check that nothing sends until three seconds of continuous silence. Verify that the final draft sends once, playback completes, and the microphone reopens automatically. Ask a second question, then stop during playback and verify that the microphone stays off. Inspect the fixture's fake engine input for the one-turn instruction. Verify that the visible user text has no instruction and only the corresponding final answer plays. Follow with dictation and a typed message and verify that neither gets the instruction or playback.
4. Switch chats during capture, while waiting, and during speech. Cancel a response, background the app, or interrupt audio focus on Android. Confirm there is no late speech or cross-chat text. Try a failed answer and a long, formatted answer.
5. On Windows, check that the menu contains only Dictate and Voice mode. Try “go ahead” by itself and at the end of a longer request. Confirm a single send after a short pause. Test “go right ahead” and “go ahead with that” and confirm neither shortens the three-second pause. In Dictate, confirm “go ahead” stays in the draft.
6. On Android, exercise the online option with the loopback fake service in the [verification guide](README.md#launch). Check the first-call disclosure and that a live call blocks local capture. Test speaker and headset routing on actual hardware before release.

## Verification on 31 December 2026

The isolated server showed the voice instruction on one opted-in turn and no instruction on the following ordinary turn. The user transcript and send ID stayed intact. The added instruction alone measured 68 tokens with `o200k_base` and 70 with `cl100k_base`. Other tokenizers and complete request totals vary. Local transcription and playback make no model API requests.

The Windows x64 Python 3.12 worker ran under Wine 11 with a virtual stereo WASAPI input at 48 kHz. A second worker played Bella through a private loopback device. The recognizer produced partials followed by the final sentence “The blue train arrives at 9 tomorrow.” One partial incorrectly said “9 PM”. Only the final result can trigger a hands-free send. The Android Java implementation recovered the same sentence from synthesized audio on the desktop JVM. Both implementations also passed silence checks.

The Android debug APK passed signature verification and all 14 packaged speech assets matched the staged files. The four packaged CPU architectures include the native ONNX Runtime libraries. The APK includes all of them and is about 358 MiB. This exercise did not establish physical microphone quality, speaker routing, phone latency, native Windows installation or a real online call.

The 29 previously affected regression files had 24 passing files on the combined run. The five remaining files passed on focused reruns after resolving a dependency layout assumption in the cloud fixture and enabling per-fixture Node compilation caches for repeated launches. Three timeouts occurred under concurrent load. Across those 29 files the final results were 666 passed and six skipped. The separate voice and call run had 373 passes and one skip across 22 files. The Electron checks had 36 passes. Android had 974 passing core tests and 148 passing app tests. These are targeted runs with overlapping coverage, not a new full-project test count.

The unsigned Windows pilot passed archive integrity and checksum verification. Its extracted UI entry point, server entry point, Electron bridge, preload and speech worker files matched the local build. No user installation or running server was updated.

## Hands-free follow-up

Both the Windows installer and Android APK include the worker or capture logic that detects the three-second pause.

A Windows Python 3.12 x64 run under Wine 11 used a virtual 48 kHz stereo WASAPI input and the local Bella voice. The worker emitted one final pause event 3.13 seconds after playback ended, including decoding time. A separate composer test exercised two consecutive sends with a simulated bridge, verified that the next capture started after playback completed, and stopped the session. The Android tests covered consecutive quiet frames across a decoding boundary, revised transcripts, stale callbacks, matching replies, playback completion, cancellation and output errors.

The focused follow-up passed 152 Android app tests, 104 Android core tests, 39 composer and dictation tests, 19 Electron tests and six Windows speech tests. The device checks above still require physical hardware.

## Offline Windows installer check

The bundled OpenBot Pilot 0.1.161 installer is 513,108,103 bytes. Its SHA-256 is `4fc86ffdd7132fd84a9f61005c8de0a5b38d73cb1a7376bf21d40e1f4f50b48f`. The installer and its embedded application archive passed integrity checks. Both the extracted application and the installed copy contained the same 2,316 speech files as a separate offline build from the verified cache. The embedded interpreter, libraries and models occupy about 356 MiB after installation.

The silent install ran in a fresh Wine 11 profile with IPv4 and IPv6 sockets blocked. Wine's PowerShell stub incorrectly reported a running application. Disabling that stub in the test profile let the installer's standard process check use its fallback. No speech setup script or user Python environment was used. The six speech tests passed against the extracted Windows runtime, including two synthesized phrases and silence. All 14 Android speech assets rebuilt from the same cache matched the previous APK inputs.

With the same network restrictions, the installed worker played Bella into a virtual 48 kHz stereo WASAPI microphone. The final transcript was “The blue train arrives at 9 tomorrow.” The worker emitted one final pause event 3.08 seconds after playback ended. This checks installed speech components under Wine. Physical Windows devices, microphone permissions and the complete Windows desktop UI still need native testing.
