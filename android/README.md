# OpenBot Android companion

The Android counterpart to the companion app: pair a phone with a computer
running OpenBot, then read and answer from the phone.

- `applicationId` — `com.openmausbot.companion`
- `minSdk` 26 (Android 8.0), `targetSdk` / `compileSdk` 37
- Deep-link scheme — `openmausbot`
- Two modules: `:core` (protocol, ported from `ios/Sources/CompanionCore`) and
  `:app` (Compose UI, Android platform)

## Server execution

Pair directly to a personal server with an administrator session. Open Settings
and find **Server execution** under the computer name. Refresh to check the
primary laptop, active work, queue and interrupted tasks. When the Windows
worker reports its status, the screen shows the number of concurrent laptop
tasks and explains whether it is busy, locked, disconnected, awaiting
enrollment or missing an authorized model. Open the section’s
settings to pause new work, allow AGY or edit the six limits in minutes.
Save applies the revision you saw. If someone else saved first, cancel your
draft and refresh. Only release an interrupted task after you verify that
its original process and any remote operation have stopped.

In a routine, open **Advanced**. An empty field uses the server default.
You can override active time, queue wait, approval wait, additional grace
and AGY result retention. The laptop disconnect delay is workspace-wide.
Old servers keep the existing timeout picker. Ordinary Companion pairing
and client-only sessions do not unlock owner controls.

### Linked devices

On the personal server, open **Server execution → Linked devices** on
your first paired device and choose **Link this device first**. Pair each
additional device with the same server before linking it. Create a link
code on the new device. Enter it on an already linked device, confirm that
the code matches, then refresh on the new device. This shares access to new
private notes and scheduled room messages. Existing notes remain separate.

To retire a device, use **Review and remove** on a linked device you want to
keep. Check the device ID and expiry, select the future room messages to move
to this device, and confirm the removal. The server signs out the removed
device and cancels unselected pending sends, including hidden ones. A send
with uncertain delivery cannot transfer. Check the conversation before
deciding whether to send it again. If the device list or schedules changed,
refresh and review the selection again.

### Scheduled room messages

In a room, write a text message and tap the clock beside **Threads**. The
clock appears for paired administrators connected to a server that supports
one-time room sends. It also opens the list when the composer is empty.
Scheduled messages support up to 20,000 characters and exclude attachments.
Mention a bot in rooms that use automatic selection. Check the room,
conversation, members and responders. **Change date and time** uses the
phone’s time zone. Check the displayed time and zone before choosing
**Confirm schedule**. Leave OpenBot running on the host. The phone can
disconnect once the server accepts the schedule.

Use **Refresh** to check changes. If a send needs review, verify the current
members and time before reconfirming. Its original responders must remain
available. To change the message itself, empty the composer and choose
**Cancel and edit**. Once the host confirms cancellation, the text returns to
the composer. Edit it and confirm a new schedule. The two operations are
separate. A canceled message has no active schedule until you confirm a new one.

If confirmation is interrupted, refresh the list and check the conversation
before retrying. Android remembers a pending confirmation only while that
draft remains unchanged in memory. If delivery is uncertain, you can dismiss
the record after checking the conversation. Dismissal cannot recall a delivered
message. Schedules from other linked devices stay read-only. You can transfer
eligible pending messages during device removal.

### Coverage for the 0.1.161 server

The [Android acceptance matrix](../docs/plans/always-on-openbot.md#android-acceptance-matrix)
includes work beyond the settings panel. The table distinguishes the
native features available for testing from the remaining integration checks.

| Surface | Current coverage | Remaining work |
| --- | --- | --- |
| Owner settings | Capability check, server identity, laptop status, revision conflict, pause, AGY switch, all limits, refresh and confirmed release. See `ExecutionClientTest` and `ExecutionSettingsWiringTest`. | Verify real server pairing, reconnect, and owner revocation during a request. |
| Owner devices | Code approval, device expiry, removal and selective schedule transfer. See `OwnerDevicesTest` and `ExecutionSettingsWiringTest`. | Exercise replacement pairing, lost responses and revocation with real devices. |
| Tasks and routines | Creation, edits, run receipts, stop and approvals, sparse limits, explicit reset and draft restoration. See `RoutineClientTest`, `RoutineRunCardTest`, `ExecutionSettingsTest` and `ApprovalCardTest`. | Per-job executor, handoff reason, progress and recovery details. Verify AGY messages and attachments with the real service. |
| Room collaboration | Existing group chats and thread navigation. See `SessionTaskCrudTest` and `TaskRulesTest`. | Plan revisions, manual acceptance, one-time sharing and room thread close/reopen. |
| Private content | No cross-device note or temporary side-question editor yet. | Linked notes, conflicts, explicit sharing, draft insertion, expiry and account-switch isolation. |
| Scheduled room messages | Create, review members and responders, reconfirm, cancel, return canceled text to the composer, and view or transfer linked sends. See `RoomSchedulesTest`, `RoomScheduleWiringTest` and `OwnerDevicesTest`. | Verify time pickers, sleep, reconnection and delivery on a phone paired to the host. |
| Navigation | Thread switching, history, pins, Inbox, drafts, commands and queued send cancellation. See `ThreadNavigationTest`, `AttentionInboxTest`, `ChatDraftHolderTest` and `SlashCommandTest`. | Queue reordering, individual reply export, completed room threads and delegation status. |
| Files and data | Uploads, downloads, attachment display, tables and model choice. See `FileDownloadClientTest`, `TableReadingOrderTest` and `BotModelClientTest`. | Shared-file search and exact edits, saved Data charts, skills, Library review, usage and recovery controls. |
| Computer access | Viewer, control leases and browser input. See `ViewerHandleTest` and `BrowserControlWiringTest`. | Verify takeover and target changes during a laptop handoff. Windows worker installation and host provisioning stay on Windows. |
| Alerts | Standard approval, question, completion and routine failure channels, notification navigation and stream recovery. See `NotificationTapCoordinatorTest` and `SessionStreamRecoveryTest`. | Verify login expiry, delayed approval warning, duplicate suppression and private lock-screen content on a device. |

## Build and test

Requires **JDK 17** and an Android SDK. Gradle arrives through the wrapper, so
there is nothing to install for it.

```sh
cd android
./gradlew :core:test :app:testDebugUnitTest :app:assembleDebug
```

CI also builds the preview APK described below (`.github/workflows/ci.yml`).
Gradle caches aggressively — a suspiciously fast `BUILD SUCCESSFUL` usually means nothing ran.
Prefix `cleanTest` when a test count matters:

```sh
./gradlew cleanTest :core:test :app:testDebugUnitTest :app:assembleDebug
```

## Installable threads preview

```sh
cd android
./gradlew :app:assemblePreview
```

Install `app/build/outputs/apk/preview/app-preview.apk`. Its launcher name is
**OpenMausBot Preview**, its application ID is `com.openmausbot.companion.preview`,
and its version ends in `-threads-preview`. Gradle signs it with the local debug
key, so no release signing material is needed. It installs beside the released
app with separate pairing, preferences and messages; it does not update that app.

Open Preview and pair using its QR scanner or manual address form. Preview does
not register the release's `openmausbot://` pairing links or system share targets.
Its file-sharing provider uses the preview application ID too.

Pull-request CI runs the core and debug UI unit tests, builds both APK variants,
and uploads `android-threads-preview-<tested-commit>-<attempt>` for 14 days. Download
and extract that run's artifact to get the same installable preview APK. Debug
keys can differ between local builds and CI runners; Android requires the same
key to update an existing preview installation. A fresh installation after
removing a differently signed preview loses only that preview's local data.

Verify conversation changes against an isolated fixture as described in
[`docs/verification/README.md`](../docs/verification/README.md), using a disposable
emulator. These builds do not exercise live pairing or a physical phone by
themselves.

## Building a release APK

```sh
cd android
./gradlew :app:assembleRelease
```

With no signing material configured this writes an **unsigned** APK:

```
app/build/outputs/apk/release/app-release-unsigned.apk
```

That is a supported outcome, not a degraded one — it is the artifact to hand to
whoever holds the release key. The filename says which of the two happened: a
signed build writes `app-release.apk` instead.

The APK is already zip-aligned by the Android Gradle Plugin, and `apksigner`
preserves that alignment. **Do not run `zipalign` or `jarsigner`.**

## Signing it

The signing key belongs to the maintainer and never enters this repository.
`.gitignore` refuses `*.jks`, `*.keystore` and `*.p12` repo-wide, and
`android/keystore.properties` alongside them.

Create a key once, outside any clone of this repository:

```sh
keytool -genkeypair -v -keystore ~/openmausbot-release.jks \
  -storetype PKCS12 -alias openmausbot -keyalg RSA -keysize 4096 -validity 10000
```

Then, for each release:

```sh
# whichever build-tools version is installed; any recent one works
APKSIGNER="$(ls -d "$ANDROID_HOME"/build-tools/* | tail -1)/apksigner"

"$APKSIGNER" sign --ks ~/openmausbot-release.jks --ks-key-alias openmausbot \
  --out app-release.apk app-release-unsigned.apk

"$APKSIGNER" verify --verbose --print-certs app-release.apk
```

Without `--ks-pass`, `apksigner` prompts for the password, which keeps it out of
the shell history. `verify` should report `Verifies` along with v2 and v3
signature scheme lines.

Keep that keystore file and its passwords backed up. Google Play ties an app to
the key that first signed it; losing it means the listing cannot be updated.

### Signing from Gradle instead

To have `assembleRelease` produce a signed APK directly, supply the key material
one of two ways. The environment wins over the file, so a CI runner cannot
silently inherit a stale `keystore.properties` from a cached workspace.

`android/keystore.properties` (gitignored):

```properties
storeFile=/absolute/path/to/openmausbot-release.jks
storePassword=…
keyAlias=openmausbot
keyPassword=…
```

or the environment, for CI secrets:

```
OPENMAUSBOT_KEYSTORE_FILE
OPENMAUSBOT_KEYSTORE_PASSWORD
OPENMAUSBOT_KEY_ALIAS
OPENMAUSBOT_KEY_PASSWORD   # optional; PKCS12 reuses the store password
```

Supply all of it or none of it. A build handed only part of the material stops
and names what is missing, rather than quietly producing an unsigned APK that
looks finished and cannot be published.

Both paths declare v2 and v3 signature schemes. v3 is what makes the key
rotatable later: without a v3 block there is no signing lineage for a new key to
prove it descends from the old one. v1 stays off — it is JAR signing, for
Android 6 and below, which `minSdk 26` already excludes.

## Versioning

There is one line to edit per release, in `app/build.gradle.kts`:

```kotlin
private val appVersionName = "1.0.0"
```

`versionCode` is derived from it as `MAJOR * 10000 + MINOR * 100 + PATCH`, so
`1.0.0` is `10000`, `1.0.1` is `10001`, `2.0.0` is `20000`. Each part must be in
`0..99`; a name outside `X.Y.Z` fails the build rather than resolving to a number
nobody chose. There is no second number to remember to bump.

Play orders uploads by `versionCode` alone and refuses one it has already
accepted, so the code has to rise whenever the name does.

## Why R8 is off

`isMinifyEnabled = false` is a decision, not an oversight, and
`app/build.gradle.kts` carries the full reasoning.

The short version: `:core` has 66 `@Serializable` classes, and
kotlinx.serialization reaches their generated serializers reflectively, by name,
at the moment a frame is decoded. R8 sees no call site for those companions and
strips or renames them. The result builds, installs and opens — then fails the
first time the phone talks to the computer, in release only, as a
`SerializationException` with a stack trace made of one-letter class names.

Turning it on means writing keep rules *and testing them* against a real pairing
and a real session, because no unit test reaches that failure mode and a
minified APK that launches proves nothing. Until someone does that work, `false`
is the tested state, and roughly 34 MB is its price.
