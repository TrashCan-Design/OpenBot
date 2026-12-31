# OpenBot Android companion

The Android counterpart to the companion app: pair a phone with a computer
running OpenBot, then read and answer from the phone.

- `applicationId` — `com.openmausbot.companion`
- `minSdk` 26 (Android 8.0), `targetSdk` / `compileSdk` 37
- Pairing links use `openbot` and the legacy `openmausbot` scheme.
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

When the server reports individual steps, **Task details** shows each step’s
ID, kind, executor, status and available timestamps in the phone’s time zone.
For a linked step the phone shows the conversation title and routine name
when available locally. The thread ID or run ID still identifies work whose
history has not loaded. Older servers may omit these links.
The list includes up to 32 queued steps. A queued step shows its expected
destination and expiry. Approval deadlines apply to the pending decision.
Review the executor and start time again before releasing an interrupted
step in Settings. Older servers may supply only IDs for interrupted work.

Open **Execution history** for recent and earlier turns, dependencies,
attempts and active time. **Older** and **Newer** move between pages.
Laptop turns can show the five most recent shared desktop actions and
their reported outcomes. Check the destination if an outcome is missing.
For a finished or interrupted conversation turn on a compatible host,
choose **Check a public GitHub branch** and enter the public repository,
branch and full expected commit ID. **Check on GitHub** sends the repository
and branch names to GitHub through the server. The five latest checks stay
with the turn. A match records the observed branch tip at that time.
It cannot establish who pushed, authorize a retry or release a held task.
If the connection drops during a check, reopen history to see whether
the server saved the result. The app will not repeat the request on its own.

In a routine, open **Advanced**. An empty field uses the server default.
You can override active time, queue wait, approval wait, additional grace
and AGY result retention. The laptop disconnect delay is workspace-wide.
Old servers keep the existing timeout picker. Ordinary Companion pairing
and client-only sessions do not unlock owner controls.

### Ask AGY

On a paired personal server with AGY configured, press and hold your saved
message in a direct chat. Choose **Ask AGY** to review the text and filenames.
This preview does not queue work. Leave the optional question empty for a
summary. Servers supporting summaries only omit the question field. To share
files, select **Include all listed attachments**. A message containing only
files requires that selection. Tap **Send to AGY** to confirm.

AGY can start on the second server when the primary laptop is offline.
The reply appears in the original chat. Reopen **Ask AGY** on the same
message from the same paired session to check progress or stop a pending
task. **Check result** retrieves the original outcome when delivery needs
review. If a request was interrupted, choose **Refresh** to inspect the
saved message again. Review any changed content before confirming. Closing
the dialog does not stop a submitted task.

On servers with bot delegation enabled, an owner can also start a new
direct request or routine prompt with `@AGY ` to let the bot ask AGY for
an answer about the request. The separate `@AGY+files ` prefix authorizes
sharing the request’s uploaded files too. Use these prefixes only when
you intend to grant that permission. They do not open the review dialog.

To export one answer in a direct chat or room, press and hold the bot’s
reply and choose **Share reply as Markdown**. Pick a destination in the
Android share sheet. The file includes the reply’s text, author and local
time. Other messages and attachment files stay out of the export.

### Conversation history and queued messages

Choose **Show completed work** on the connected roster to revisit up to ten
recently finished conversations. Threads waiting for a teammate stay under
**Needs attention**. A room also shows who is working and who is waiting in
the current thread.

Open a room’s thread list to read **Completed conversations**. Paired
owners can close and reopen a conversation after confirming. Closing keeps
its transcript readable and hides the composer. Pending work, unanswered
requests and schedules can block closing. Direct messages between bots do
not support this action.

Above the direct chat composer, use the up or down arrow to swap adjacent
queued messages. The server determines which pairs the paired owner can
move. The list updates from the server, and a queue change during the move
requires a fresh check.

To change a queued room message, tap **Edit this queued message**. Once the
server confirms cancellation, the composer restores the message and its
uploaded file references above your current draft. Keep those references in
the draft to include the same files when you send it again.

### Owner usage and skills review

On a paired owner device, **Settings → Usage this month** shows the server's
current-month totals grouped by bot, model, person, day, engine or routine.
Unpriced turns are counted separately. **Settings → Skills Library** lets the
owner search the server's catalog and read an individual skill's instructions,
warnings and assignments. Eligible local imports show **Enable skill** or
**Disable skill** after loading. Review the instructions and bot list, then
confirm the change separately. A change to the skill or the affected bots
invalidates that review. If a reply is lost, reopen the catalog to check the
saved state. Packages, every-bot skills, skills with over ten assignments and
servers without revision support keep the read-only view.

Under **Settings → Server execution**, open a current step or use **Open thread**
on a history entry to return to its chat while connected to that server.
The owner can check a GitHub result or a signed receipt without repeating the
operation. After verifying a teammate has stopped, the owner can skip that
interrupted step and let its waiting parent receive the failure. For a recoverable
root or teammate without a checkpoint, enter only the remaining instructions
in the confirmation dialog to continue with the remaining budget.

**Settings → Organization Library** lists the packages currently offered by
the connected organization. Open an available package to review its summary,
outcomes and release notes. **Settings → Saved Data charts** lists the ready
chart cards for a selected bot and shows the server-rendered image. Both views
are read-only and hide their contents when the owner session disconnects. A
chart may be listed while its image is unavailable because the Data engine is
offline.

### Room plans, notes and side questions

On a paired personal server, use **+ → Room plan** in a room or **+ → Private
notes** in a direct thread. Both editors require an administrator session.
Opening the menu alone leaves note content on the server. A newer saved
version blocks a conflicting save. Copy your edits before reopening to read
the latest version. The editor keeps unsaved changes in memory only.

The plan belongs to the room. To consider a bot’s suggestion, wait until the
room is idle and select **Review a bot reply as a proposal**. Choose a reply
from a current member, review the changes, then choose **Approve and save**.
**Draft a request** appends the saved plan and a request for revisions to the
current draft in an open thread. Review the draft before sending.

Notes belong to one thread. The editor indicates when your linked devices
share a note. Use **Show earlier notes from this device** to inspect the old
device note. **Copy to linked devices** is available only when the linked
note has no saved revision. To ask about a saved note, choose **Share with
bot once**, check the displayed model and note, enter your question and
choose **Send note and question**. The answer stays in the temporary dialog.

Use **+ → Ask a side question** for a separate conversation with a supported
model. To include one message from this thread, choose **Quote a message**,
review the selection and enter a question. The phone sends the message ID
and the server looks up its text in the active conversation. A quote applies
to that question only. Use **Remove quote** to ask without it. Use **Insert into
draft** to append the latest answer without sending it, or **Save as new
chat** to make a separate thread. **Stop and close** cancels a pending
question. A temporary conversation ends after 20 answers or one hour of
inactivity. Closing, disconnecting, changing models or switching accounts
discards the local view. Check the thread list after an unconfirmed save.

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

### Shared text folders

On the connected desktop, open **Linked devices** and choose **Allow search
only** or **Allow search and edits** for this phone and folder. Linking
devices alone grants no folder access. The desktop must grant access again
after reconnecting.

On the paired phone, open **Settings → Search shared text folders**. Select a
folder and search for the passage. For an editable file, tap the matching
line, specify one exact passage and its replacement, then review the edit.
Close other editors and back up the file before choosing **Replace text once**.

If the result is uncertain, choose **Check result**. This checks the saved
receipt without repeating the write. The desktop owner can inspect the file
and backup and close the review. A reviewed edit still has an unconfirmed
outcome. Search again and inspect the current file before starting a new edit.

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
available.

On a host that supports **Edit schedule**, you can change the text, mentions
and time in place. Review the current members, responders and time, then
choose **Confirm changes**. Your chat draft stays untouched. A pending message
can still go out at its original time until the host accepts the changes.
If the schedule changed elsewhere, refresh and check the latest version.
You can copy the unsaved text before leaving the editor.

To move the text to an empty composer, choose **Cancel and edit** and
confirm cancellation. This also works on older hosts. A canceled message has
no active schedule until you confirm a new one.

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
| Owner settings | Capability check, server identity, laptop status, revision conflict, pause, AGY switch, all limits, refresh, confirmed release, paged execution history, shared desktop actions and public GitHub branch checks. See `ExecutionClientTest`, `ExecutionSettingsWiringTest`, `ExecutionHistoryTest` and `ExecutionHistoryWiringTest`. | Verify real server pairing, reconnect, and owner revocation during a request. |
| Owner devices | Code approval, device expiry, removal and selective schedule transfer. See `OwnerDevicesTest` and `ExecutionSettingsWiringTest`. | Exercise replacement pairing, lost responses and revocation with real devices. |
| AGY in direct chat | Inspect a saved message, confirm a summary or question, include attachments, view status, stop or check an uncertain result. See `AgyTest` and `AgyWiringTest`. | Verify a real paired phone receiving replies and attachments from Second. |
| Tasks and routines | Creation, edits, run receipts, stop and approvals, sparse limits, explicit reset, draft restoration, executor, queue holds, deadlines, interrupted step details and owner-only conversation and routine links. See `RoutineClientTest`, `RoutineRunCardTest`, `ExecutionHistoryWiringTest`, `ExecutionSettingsWiringTest` and `ApprovalCardTest`. | Verify step associations, messages and attachments with the real service. |
| Room collaboration | Group chats, confirmed close and reopen, completed history, member queue status, room plan revisions, manual approval and insertion into an unsent draft. See `ConversationDialogsTest`, `SessionTaskCrudTest` and `TaskRulesTest`. | Verify history and reopen on two paired phones. |
| Private content | Linked notes, revision checks, confirmed device note import, explicit one-shot sharing, temporary side questions with optional quotes, draft insertion and new chat saves. See `ConversationAccessTest` and `ConversationDialogsTest`. | Verify real account switching, background expiry and offline revocation on a phone. |
| Scheduled room messages | Create, edit by revision, review members and responders, reconfirm, cancel, return canceled text to the composer, and view or transfer linked sends. See `RoomSchedulesTest`, `RoomScheduleWiringTest` and `OwnerDevicesTest`. | Verify time pickers, sleep, reconnection and delivery on a phone paired to the host. |
| Navigation | Thread switching, history, pins, Inbox, drafts, commands, single-reply Markdown export, delegation status, completed work, queued send cancellation and reordering. See `ConversationActivityTest`, `ThreadNavigationTest`, `AttentionInboxTest`, `ChatDraftHolderTest`, `ReplyExportTest` and `SlashCommandTest`. | Check concurrent queue changes and member handoffs on paired devices. |
| Files and data | Uploads, downloads, attachment display, tables, model choice, owner usage report, saved Data chart images, organization Library package review, Skills Library catalog and per-bot assignments, shared-folder search, and hash-checked exact edits on an atomic-capable writable desktop. A saved edit receipt can be checked after a lost response. See `SkillsLibraryDialogTest`, `FileDownloadClientTest`, `TableReadingOrderTest`, `BotModelClientTest`, `UsageClientTest`, `OwnerReadViewsTest`, `SharedFileSearchTest` and `SharedFileEditTest`. | Verify the edit outcome on a disposable Windows desktop. Local imports support confirmed enablement and disabling. Import, deletion and organization package changes stay on desktop. |
| Computer access | Viewer, control leases and browser input. See `ViewerHandleTest` and `BrowserControlWiringTest`. | Verify takeover and target changes during a laptop handoff. Windows worker installation and host provisioning stay on Windows. |
| Alerts | Approval, question, sign-in and approval-grace alerts use the urgent channel; completion and routine failure use their existing channels. Notification content is private on the lock screen, taps preserve the server and thread destination, and the stream recovers after reconnect. See `NotificationMappingTest`, `NotificationDirectionTest`, `NotificationTapCoordinatorTest` and `SessionStreamRecoveryTest`. | Verify login expiry, delayed approval warning, duplicate suppression and private lock-screen content on a device. |

## Build and test

Requires **JDK 17** and an Android SDK. Gradle arrives through the wrapper, so
there is nothing to install for it.

```sh
cd android
./gradlew :core:test :app:testDebugUnitTest :app:assembleDebug
```

Gradle can reuse previous test results. To run both suites again and build
the debug and preview APKs, use the following command.

```sh
./gradlew :core:test --rerun :app:testDebugUnitTest --rerun :app:assembleDebug :app:assemblePreview
```

## Installable threads preview

```sh
cd android
./gradlew :app:assemblePreview
```

Install `app/build/outputs/apk/preview/app-preview.apk`. Its launcher name is
**OpenBot Preview**, its application ID is `com.openmausbot.companion.preview`,
and its version ends in `-threads-preview`. Gradle signs it with the local debug
key, so no release signing material is needed. It installs beside the released
app with separate pairing, preferences and messages; it does not update that app.

Open Preview and pair using its QR scanner or manual address form. Preview does
not register the release’s `openbot://` or `openmausbot://` pairing links or system share targets.
Its file-sharing provider uses the preview application ID too.

The [Android test workflow](../.github/workflows/android-test.yml) runs the
core and debug app tests, compiles the preview APK and runs emulator tests
on the configured release branches. The [packaging workflow](../.github/workflows/package-win.yml)
publishes the preview APK in the `android-apk` workflow artifact for 14 days.
Debug keys can differ between local builds and CI runners. Android requires the same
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
OPENBOT_KEYSTORE_FILE
OPENBOT_KEYSTORE_PASSWORD
OPENBOT_KEY_ALIAS
OPENBOT_KEY_PASSWORD   # optional; PKCS12 reuses the store password
```

Gradle also accepts the legacy `OPENMAUSBOT_` prefix. For each setting it
checks `OPENBOT_` first. A partial signing configuration stops the build
and names the missing settings.

Both paths declare v2 and v3 signature schemes. v3 is what makes the key
rotatable later: without a v3 block there is no signing lineage for a new key to
prove it descends from the old one. v1 stays off — it is JAR signing, for
Android 6 and below, which `minSdk 26` already excludes.

## Versioning

There is one line to edit per release, in `app/build.gradle.kts`:

```kotlin
private val appVersionName = "1.0.0"
```

Gradle derives `versionCode` as `MAJOR * 1000000 + MINOR * 1000 + PATCH`.
For example, `1.0.0` gives `1000000`, `1.0.1` gives `1000001`, and `2.0.0`
gives `2000000`. The build requires three integer components in `0..999`.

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
