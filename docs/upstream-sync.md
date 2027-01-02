# Upstream review

| Date (UTC) | Upstream main | Fork base | Review |
| --- | --- | --- | --- |
| 2026-11-01 | `cdbf1495d3f1b6951bfa702d20663a11a3bf67f4` | `007f92a317a5e4deca0a3553f8396036668f3503` | 38 upstream commits reviewed for applicable fixes before the OpenBot refactor. |
| 2026-11-01 (later) | `ac08cf72a70f4d334ea39e9044ecc514c0c1056c` | `007f92a317a5e4deca0a3553f8396036668f3503` | One additional sidebar fix (`1f35a3449`) ported: Simple mode now shows threads awaiting the person. |
| 2026-11-02 (Asia/Kolkata) | `6e32504b9d08674834bef034d76787751f39d9a3` | `007f92a317a5e4deca0a3553f8396036668f3503` | Reviewed 11 new upstream fixes. Ported coordination, key-engine hints, active remote notifications, Cursor MCP repeat detection, and Windows lease fixes. The rail wording fix has no matching key or UI in this fork. |
| 2026-11-03 (Asia/Kolkata) | `f52effc1a5871e4e54b3d2c699336a28c6cb1f97` | `35d74856cbc555b2224ca7b424f4cb5da0e77479` | Reviewed 71 subsequent commits (including merges), porting applicable memory writes, capture flushing, Windows test timing, completion notices, self-hosted pairing, remote computer UI, browser fake-IP rules, IME input, bubble wrapping, ACP provider errors and 429 handling, local-model tool budget, mascot scheduling, and initial page titles. Adapted updater tests to the local-only bridge and isolated their state per test. |
| 2026-11-06 (Asia/Kolkata) | `aede7d817df9bc4142ab569128d4462dcdee1b31` | `e37c79138006d659723436d4e64875b3f9f8f590` | Reviewed commits since the 5 November upstream check `e7317a7`. Ported the retained turn-watchdog sleep correction (`e39d9b0`) with a focused regression test. The remaining new fixes concern removed hosted accounts, unrelated integrations or UI, and Mac Docker discovery; they do not alter the Windows self-hosted VPS path in this change. |
| 2026-11-06 (Asia/Kolkata, later) | `dd64479da27bc43812615b83907df38e1f9e805b` | `e37c79138006d659723436d4e64875b3f9f8f590` | Two first-parent merges landed after `aede7d817` (00:06 and 00:40 IST). Neither is ported. |
| 2026-11-06 (Asia/Kolkata, 3:05 AM) | `a51e2abba3d13ca3a1eee1c5a57a96a530d40deb` | `e37c79138006d659723436d4e64875b3f9f8f590` | Five first-parent merges after `dd64479`. The locale fallback and per-person language fixes sit on Portuguese catalog and hosted-cloud code this fork does not share. The 0.1.142 release bump and the two train merges are not bug fixes for the retained VPS path. None ported. |
| 2026-11-06 (Asia/Kolkata, 9:58 PM) | `8d56ad4ef8440057e101f8c8f1dd4d7389a43c29` | `00f053431a9b9b4c605cf6a286e6b39da8881f78` | Upstream `HEAD` is still `8d56ad4` (merge of #4635, 9:08 PM IST). Nothing newer. From the range since `a51e2ab`, ported: data-lane interrupt redelivery (`b400065`), CLI send conversation selection (#4577), pairing TTL and CI tokens (#4579), `doctor --host` adapted for the Windows app and a desktop-only VM (#4580), explicit stdio MCP (#4574), and command-MCP restart without rewriting saved keys (`57b4fb0`, `6d25919`). Not ported: Brazilian Portuguese, larger Ollama context, the encrypted phone connection (#4561), MausBot Relay (#4565, #4575), SMTP sign-in (#4582), Command Code (#4624), Responses fallback (#4184), local-model text tool calls (#4180), Boat file copy and background exec (#4553, #4567), page map data (#4563), hosted HTTPS/tunnel (#4617, #4626), and the Admin connector (#4609, #4621, #4625, #4635). Those connector and tunnel commits require upstream's Admin or cloud-home deploy path. |
| 2026-11-07 (Asia/Kolkata) | `a149c8735be6f40b4db79e4315958495ae5678a8` | `2b3e8d8e8db3dce7e390e17c5c12511313c0b3a2` | First-parent commits since `8d56ad4`: team sleep (#4642), no send cap (#4676), rail local workspace (#4677), release v0.1.144 (#4685), signed-in ends hold (#4681), cloud local MCP (#4640), box install (#4622), box launcher (#4589), stuck states (#4648), Antigravity cloud sign-in (#4678), room pages view-only (#4612), email providers (#4696), OpenCode model refresh (#4698). None are ported in the shared-desktop observation change. They are hosted-cloud, box/admin, release, locale-unrelated UI, or engine-catalog work. |
| 2026-11-07 (Asia/Kolkata, later) | `1bc4749aa8307d7d6998bf86de4ef6478460dd93` | `375aff47f7674bb6e4ef0a82875bf08cc60b5aa9` | First-parent commits since `a149c873`: voice-note parking (#4700, #4711, #4712), OpenCode discovery and thread capability (#4706, #4699), chat-engine tool mounting (#4701), cloud-computer start errors (#4709), phone routes (#4695, #4724), engine self-update (#4713), relay usage (#4689), workspace rail (#4718, #4727), HighLevel removal (#4637), releases 0.1.145 and 0.1.146. None ported. The OpenCode capability fix is that engine's shared process, not this fork's desktop viewer. Screenshot delivery, sandbox typing, Thinking, the Windows overlay, and Grok import are implemented from this fork's own paths. The shared desktop asks for 6 GiB only after Docker reports that container as ours and `docker info` shows at least 1.5 GiB left on the host; a higher or unlimited cap is left alone and the container is not recreated. |
| 2026-11-11 (UTC) | `6199598` | `1ef9616956622a69550f5d7869f93270deb371cc` | Reviewed upstream releases v0.1.147 through v0.1.152 (HEAD `6199598`). Candidate bug fixes identified for porting: OpenRouter reasoning token limit stalling long turns, connected app connection error isolation so whole turn does not crash, Codex model provider startup, linked files >25MB save disclosure, and host sandbox isolation hardening. Excluded/skipped: Meeting Notes guest bot integration, MausBot Cloud queue optimizations and Starter tier bot limits, Relay/phone connections, auto-updating engine binaries, and vendor engine connectors (Kiro, ModelGo). |

The fork retains local and self-hosted features. Upstream changes that require
MausBot-hosted accounts, billing, or Boat computers are not ported.

The 6 November follow-up is upstream `dd64479da`. Pull request #4549 only
collapses one optimistic-message call in `src/state/store.tsx` and rebuilds
`shared/app-frame/app-host.html`. This fork's store does not have that call.
Pull request #4504 adds Brazilian Portuguese across 626 files, including
hosted-cloud copy. It also lazy-loads `undici` from
`server/drivers/openai-chat-fetch.ts`, a module this fork does not have. The
locale itself is not a bug fix for a retained path, so it stays upstream.

The Claude account-config fix (`785be84`) changes a module absent from this fork.
The engine startup cache change (`3a2d563`) depends on upstream performance
refactors not present here. Larger Ollama context, Responses API, and local-model
tool-call changes (`9022b06`, `5bfb0f0`, `6371611`) require separate integration
and regression work; they were not included in this scoped bug-fix pass.

## Shared-desktop safety follow-up — 7 November 2026 (Asia/Kolkata)

Checked official upstream `07d5e152a90ac8c21cb8fe79001cca43f2e8748d` against
PR #7 head `375aff47f7674bb6e4ef0a82875bf08cc60b5aa9` before this follow-up.
Adapted `469583b47b13ef2c73ed15273d85ca49cc081d7e`: OpenCode's process pool
must not share a working folder between different threads, even after an old
session closes, because the native process retains that folder's MCP registration.
Other folders and repeated turns of the same thread keep their existing pooling.

Adapted only the strict schema compatibility portion of `f6af8a06`: schemas
without `$schema` may use 2020-12 keywords; compilation tries strict draft-07,
then strict 2020-12. Unsupported constraints/references still refuse that tool.
A tool with an unsupported schema no longer removes its valid neighbors. The
existing 128-tool limit, per-turn selection and approval checks remain in place.
No large-catalog or lenient-validation feature was ported.

The latest Boat-start changes do not apply to the removed provider. No vendor
Admin, hosted cloud-home deployment, relay, or billing path was restored. The
selected optional features listed in `selected-upstream-work.md` remain pending;
this follow-up does not authorize or implement them.

## Windows build preparation — 7 November 2026 (Asia/Kolkata)

Fetched official main 1bc4749aa8307d7d6998bf86de4ef6478460dd93 and reviewed
the ten-commit range after 07d5e152 against the retained fork before editing.
The two upstream version bumps do not set this fork's version. Relay metrics,
Cloud rail/place/phone routing and removal of the hosted HighLevel integration
are not imported into this Windows artifact build. Engine self-updating is a
new behavior and is not selected. Attachment/voice-note fixes change newer
shared driver/attachment contracts and need a separate compatibility review;
they are not blindly cherry-picked or claimed implemented here.

This build uses the fork's current shared-desktop code and corrects its two
observed route-ratchet/OpenCode-fixture regressions. It restores the existing
installer branch's build trigger using package-win.yml instead of copying the
obsolete fork-windows.yml repository-name checks.

## Windows updater publication — 7 November 2026 (UTC)

Rechecked official upstream main before editing: it remains
`1bc4749aa8307d7d6998bf86de4ef6478460dd93`, already reviewed above. No new
upstream fixes are pending in that range. This scoped correction connects the
fork's successful installer branch to its own GitHub Release feed, shares
publication validation with the existing main-branch release workflow, and
adds regression tests. No application feature or vendor service is added.

## Upstream sync — 11 November 2026 (UTC)

Checked official upstream `milind-soni/OpenMausBot` releases `v0.1.139` through `v0.1.153`
(`6f226f15d`) against fork base `1ef9616956622a69550f5d7869f93270deb371cc`
(`codex/windows-installer`).

Ported bug fixes:
1. Unified 100 MB upload / attachment limit (`66ccb6da6`): `shared/upload-limits.ts`, `server/message-file.ts`, `server/attachments.ts`, `server/bot-attachment.ts`, and `src/lib/composer-attachments.ts`. Prevents 25 MB size failures when attaching large bot-generated files and videos, keeping 25 MB `PREVIEW_MAX_BYTES` strictly for in-memory streaming players.
2. Browser CDP detached session hang fix (`6656cb410`): `server/browser/cdp/connection.ts` immediately rejects `waitFor()` on detached sessions rather than timing out after 30 seconds.
3. Browser CDP command cleanup on transport failure (`780faf821`): `server/browser/cdp/connection.ts` cleans up pending commands and clears timers when transport send throws.
4. Browser CDP prompt cleanup on renderer detach (`41204110d`): `server/browser/cdp/auth.ts` and `server/browser/cdp/dialogs.ts` clear pending dialogs/challenges when renderer detaches.
5. Browser CDP document lifecycle stale event filter (`661e62ff6`): `server/browser/cdp/wait.ts` ignores lifecycle events from older documents during navigation.
6. Shared VPS Desktop recovery lease cleanup: `server/shared-vps-seat.ts` clears timer and releases control lease during `finishDrain` on recovery.

Banned upstream features skipped per fork policy:
- MausBot Cloud queue balancing, Starter tier bot limits, and hosted infrastructure (`#5358`, `#5340`).
- Boat cloud VM integrations, provisioned remote cloud machines, and billing routes.
- MausBot Relay tunnels (`serve --relay`, `#5353`, `#5357`).
- External guest meeting bots (Google Meet / Teams / Jitsi).
- Runtime engine binary auto-updates and vendor engine additions (ModelGo, Kiro).

## Device link test — 21 December 2026 (UTC)

Compared upstream `a227aaf37` with OpenBot `cbc237aee` for the Windows
device link failure. Adapted the test split from `b400065ae`. The loopback
WebSocket checks sign-in and address refusal. A separate test advances a
mock clock past the opening deadline. Production timeouts are unchanged.

## Chat layout and shared VPS routing — 22 December 2026 (UTC)

Compared upstream `9f45fd9d8` with OpenBot `80806f7d9`. The only change since
`a227aaf37` adds Claude Opus 5.6 and Sonnet 5.6 to the model catalog. It
contains no fixes for this fork's chat layout or browser routing. Nothing ported.

## CI timeouts — 23 December 2026 (UTC)

Compared upstream `579b3ffa54` with OpenBot `ee561e824`. The 60 commits since
`9f45fd9d8` include updated shard weights, Antigravity skill diagnostics and
Windows cleanup for interrupted Codex workers. None changes the Antigravity
read cancellation test or the control-plane cleanup sweep. No upstream patch
applied to these failures.

## 2026-12-24

Compared milind-soni/OpenMausBot at `692cf55a94c80be86fa7ce01fcf1360fa0b21739`
with this fork at `6fd06d8e8`. The 0.1.156 release is reserved for this
fork's optimizations. Defer all upstream ports, including context sizing and
image changes, to the next release review. Recheck applicability against the
shared VPS gateway and local provider integrations before porting.

## Tool definitions and conversation context — 25 December 2026 (UTC)

Fetched `milind-soni/OpenMausBot` at `acf6b78c649876a96b88b6cb9d3f53edfbbfd11a`
(0.1.217). Checked the proposed 0.1.216 reference `36f373d31` against
OpenBot `fdaa3fa9e`, which has the same source tree as `5152162fb`.
The applicable changes are included in OpenBot 0.1.157.

- Adapted tool description compaction, Claude per-tool deferral, custom MCP
  catalog search and context window recognition. Search uses this fork's
  permission checks, held results and scoped proxies. Data and Pages reuse
  the bot's exclusion list. Other optional groups from upstream depend on
  integrations absent from this fork.
- Scoped the 55,000-byte target to older native Antigravity ACP clients.
  [Google's CLI issue](https://github.com/google-antigravity/antigravity-cli/issues/1530)
  describes lazy discovery from 1.5.26. The standalone ACP driver retains its
  own discovery behavior. Protected descriptions and tool names take precedence
  when a server cannot fit its share.
- Added stable section change tracking, bounded connector catalog reuse,
  smaller routine browser observations, and selective reuse of working
  context in Chat Completions. Kept durable messages, explicit user requests,
  permission controls, shared desktop checks and provider-managed history.
  Skipped upstream hosting, meeting integrations and model-based summaries.
- Kept the shared VPS checks specific to this fork. Returning to a known
  title can combine a text read of the assigned window with foreground
  verification. Multi-term lookup operates on one authorized saved result.
  The chat driver can reuse tool order and compiled argument checks while
  still applying the live selection. Context warnings use local measurements.
- Checked the affected drivers, gate, browser result handling, tool selection,
  prompt delivery and usage with automated tests. Two turns in an isolated
  fake-provider conversation verified reuse of unchanged instructions. The
  packaged server smoke test passed. Live provider token savings are unmeasured.

## Codex tool catalogs and turn usage — 26 December 2026 (UTC)

Compared OpenBot `b951e2cac` with `milind-soni/OpenMausBot` at
`f85029a0e2c635cf3162be4a859484def4d30f59` (0.1.219).

- Adapted upstream's process-local Codex Apps and Plugins switches and
  literal MCP key handling. This fork also disables personal Codex MCP
  entries for unrestricted bot turns. OpenBot registrations keep their
  existing selection, approval and credential controls.
- Extended lazy tool lookup to large optional catalogs in native Codex.
  Agents, Browser and Computer stay directly addressable. Tool names and
  protected descriptions can exceed the 16,000-byte compaction target.
  Surface selection already belongs to the volatile prompt in this fork.
- Kept the fork's process cleanup. The upstream Windows shutdown changes
  depend on a different CLI tree and warm worker lifecycle. Skipped
  upstream hosting and meeting integrations.
- Verified start and resume against Codex CLI 0.179.0 using a loopback
  provider, synthetic responses and disposable homes. In a separate CLI
  probe with only Agents and Data, the first greeting request was 47,778
  bytes in both configurations. A full catalog lookup yielded a subsequent
  request of 83,568 bytes before compaction and 72,250 after. Returning
  names only gave 49,385 bytes with the new configuration. These are JSON
  request sizes without the full bot prompt. No live token or billing
  measurements were taken.
- In Codex CLI 0.179.0 a thread-level MCP table could re-enable personal
  servers disabled at launch. Kept those exclusions through start and
  resume and checked for extra project servers in the effective settings.
  Disposable MCP processes confirmed that only the registered fixture
  started in the scoped and unrestricted test cases.

### Direct chat, CLI tool lists and desktop recovery

Reviewed the same upstream commit `f85029a0e2c635cf3162be4a859484def4d30f59`
against this fork's direct chat, CLI and self-hosted desktop paths.

- Adapted the split between core and optional tool lists for direct chat.
  Data, HighLevel and Device use a searchable menu when large. Existing
  custom servers keep their context share. The menu checks the original
  arguments and presents the underlying operation for approval.
- Reserve space for both team and personal app directories on crowded
  menus. Each action keeps its own server identity for approval.
- Enabled the existing Agents bridge by default on the eight direct chat
  drivers. A tool selection or an explicit opt-out keeps individual tool
  names. Outbound tools retain their existing approval checks. The final
  tool order now includes the optional question tool.
- The built-in Computer and Browser lists target 16,000 bytes each. Managed
  CLI proxies on the shared stdio path also use this target. Kept the
  version-specific Antigravity path, Claude's own checks and the separate
  Codex launch policy. No changes to credentials or reasoning levels.
- A local direct-chat fixture used the default Agents list, Data, Obscura
  and the recorded desktop input schemas. Serialized tool definitions fell
  from 68 entries and 48,507 bytes to 46 entries and 27,314 bytes, excluding
  the optional question tool. This measures one menu before provider
  processing. Model token use and costs depend on the actual request.
- Shared VPS handback, cold status checks and wake behavior use fork-local
  fixes. The healthy shared status fixture uses one paired Docker inspection
  and one in-container check. Ownership, image, isolation and health checks
  still gate readiness. No hosted infrastructure was added.

### OpenBot 0.1.159 bug fixes, 26 December 2026 (UTC)

Compared upstream `afa85dd7f063600eebb63c6ba9345b4130f33d61` with
OpenBot `c27f431e64eaa70991873112b7c18d31862c3f98` for the reported issues.

- Adapted bounded replay of live updates to the fork's independent snapshot
  requests. Chat can open while the instance list and settings load.
  Upstream's first snapshot cursor and sharing protocol use different routes.
- Kept the fork's driver lifecycle, desktop ownership checks and regression
  suites. Upstream changes to Claude process startup, hosted accounts, bot
  sharing and release packaging fall outside this round.
- Verified native search events on Codex CLI 0.179.0 with a loopback provider
  and disposable sessions. The session log contains search calls and outputs
  on both start and resume. Usage counters alone cannot identify a search.
  The Data catalog in this fork lists five tools at 6,293 serialized bytes.

### OpenBot 0.1.160 release setup, 27 December 2026 (UTC)

Checked upstream `aab799b4f71e4aafa337b4ee7a43960f3afbdb62` during the
0.1.159 test repair and `9d1e0055bff993f6a763a0b29ff31d40909d4e34`
(0.1.222) against the merged OpenBot base `b11bd1170`.

- Upstream's engine-switch test still used the original timing. Kept the
  fork's teammate readiness and idle checks from the 0.1.159 repair.
- Upstream builds Windows artifacts on manual dispatch. Kept OpenBot's
  release-branch builds, installer-only publication guard in package-win.yml
  and Android test triggers. All 13 workflow tests passed locally.
- Upstream added host file editing and search, and changed checkpoint byte
  preservation and skill description escaping. These fall outside the
  version bump. No upstream code was imported.

## OpenBot 0.1.160 implementation, 27 December 2026 (UTC)

Fetched `milind-soni/OpenMausBot` at
`1aa6f5fc2855e8fad4aafe66b96208a261b2a83d` and compared it with OpenBot
`85796f169a049cfdcb1ae3f7a1bd0cb923b4a116`. The eight non-merge commits
since the [implementation plan](../implementation_plan.md) comparison at
`c8b698bbc` required no additional ports.

- The 0.1.223 version, cask, release list and data-format marker belong to
  upstream. OpenBot keeps its existing release and storage contracts.
- The conditional Unread row is outside the selected interface work. This
  fork has no matching ChangeAlerts editor access to repair.
- The Windows test changes target upstream's event-feed and direct-message
  route suites and usage cache fixture. The route suites are absent here.
  OpenBot has `server/usage-ledger.test.ts` but it lacks the affected cache
  fixture. Kept the existing OpenBot timing and cleanup checks.

The [implementation and verification record](verification/openbot-0.1.160.md)
maps the local changes to the earlier upstream findings. No upstream branch
was merged. Vendor hosting and Boat integrations remain excluded. Shared
VPS repair, sandbox policy and browser routing were left alone.

## OpenBot 0.1.160 follow-up — 28 December 2026 (UTC)

Fetched upstream HEAD again before editing and compared
`1aa6f5fc2855e8fad4aafe66b96208a261b2a83d` with OpenBot
`85796f169a049cfdcb1ae3f7a1bd0cb923b4a116`. Upstream was unchanged
since the 27 December implementation check. No new commits needed porting.
The local follow-up covers queue display after steering, preservation of
named Data results and chart edits, and line endings and filenames in
authorized shared folders. See the [verification record](verification/openbot-0.1.160.md)
for the cases and platform limits.

## Database audit follow-up — 28 December 2026 (UTC)

Fetched `milind-soni/OpenMausBot` main at
`1aa6f5fc2855e8fad4aafe66b96208a261b2a83d` and checked the twelve database
findings against the local tree based on
`85796f169a049cfdcb1ae3f7a1bd0cb923b4a116` before editing.

| Finding | Decision |
| --- | --- |
| 1. Automatic Data results | Adapted `eea768514` to persist the counter before use. Added create-only allocation for occupied names and checks for in-flight writes. Explicit named replacement remains available. |
| 2. Card edits and removals | Upstream still edits cached cards before saving. Commit a new sheet before publishing it or dropping obsolete results, including during pruning. |
| 3. Restored Data cards | Reviewed `e76762171`. Its at-rest DuckDB export expands archive coverage. Kept this fork's exclusions, snapshot list and format. Warn on export and invalidate missing result references during restore while keeping SQL, chart specifications and text cards. No automatic query execution. |
| 4. Bot and room deletion | Upstream uses a different registry. Use the existing local SQLite transaction and a pending command receipt to coordinate the registry save, private notes, plans and indexed memory. Startup checks ownership before completing interrupted work. |
| 5. Command receipts | Scrub thread-scoped digest and hook payloads on deletion, retaining the keys to suppress duplicate commands. |
| 6. Late screen frames | Upstream still publishes before relinking. Stage the insert, frame pruning and child links and commit together before changing the cache or sending events. |
| 7. Sync trash | Upstream still renames before recording the destination. Record the pending move and invalidate the cached file hash first. Reconcile interrupted moves on reopening the existing sync store. |
| 8. Assignment history | Apply the existing cutoff to every assignment in a tree. Preserve the retention period and schedule. |
| 9. Full-text indexes | Adapted the unchanged-text trigger guard from `29df68960`. Install triggers and populate missing indexes atomically. Check legacy external content before trusting it. Keep the existing tokenizer and tables. |
| 10. Unicode search | Used upstream's matcher and snippet handling from `ab24b7529`, `cf4bd6623` and `f4fd16a21`. |
| 11. Automatic notification reads | Adapted `2562e73cd` to share the existing visibility, recipient and spend checks across room, bot and task reads. Kept the current feed schema. |
| 12. Notification insert | Upstream hardcodes unread. Persist the supplied boolean and retain the unread default for new notifications. |

No upstream branch was merged. No removed hosting, computer provider,
account service or other integration was enabled. The tests use synthetic
data and isolated homes. Existing personal databases were left untouched.

The verification runs covered 1,424 passing tests in 74 distinct server
and repository suites, 51 Electron sync tests and 102 local broker tests.
Three platform-specific checkpoint cases were skipped on Linux. TypeScript,
lint, the 16 locale catalogs, file-size and route limits, tool schemas and
the packaged server checks passed. A disposable fake-engine conversation
settled and its reply was read back. Both the message and runtime databases
passed SQLite integrity and foreign-key checks. Failure tests exercised
rejected inserts, relinking, metadata saves, registry saves, final commit
failure, interrupted indexing and reopening a pending trash move.

## Always-on server planning — 28 December 2026 (UTC)

Fetched `milind-soni/OpenMausBot` at
[`acc42ea92267955f53d04d73016a05acf5a29f7d`](https://github.com/milind-soni/OpenMausBot/commit/acc42ea92267955f53d04d73016a05acf5a29f7d)
and compared it with `release/0.1.160` at
`f899b317cd9ae69320ebb84fe3380afb09f11532` before writing the
[always-on design and verification plan](plans/always-on-openbot.md).
The histories have 337 fork-only and 11,247 upstream-only commits.
Two upstream commits followed the previous check at `1aa6f5fc2`.

- `7b1b2d69b` stabilizes workspace tabs during switching, native resizing
  and page recovery. Its tab implementation depends on upstream's
  `PlaceTabs.tsx`, which this fork does not ship.
- `acc42ea92` removes the vertical workspace switcher. Keep this fork's
  current desktop navigation and saved preferences.

Neither change affects server execution, shared contracts, Android or
release workflows. No port was needed. The plan records isolated checks
of the existing move, scheduling, desktop sharing, server limits, Data
and packaging behavior. No app settings or deployment were changed.

## Always-on development — 29 December 2026 (UTC)

Fetched `milind-soni/OpenMausBot` at
[`5b1412c98e1d5105e5769fc4d0434ccb39c5a7fa`](https://github.com/milind-soni/OpenMausBot/commit/5b1412c98e1d5105e5769fc4d0434ccb39c5a7fa)
and compared its retained features with this fork at `fb0f8104b`. The
upstream range after `acc42ea922` contains 410 commits. No upstream branch
was merged.

| Upstream fix | Decision |
| --- | --- |
| `00eed132f`, `998735344` | Ported plain web URL validation for engine sign-in and bounded image upload with exact receipt checks. |
| `02fdc7736`, `5f3400a00` | Ported visibility checks on synced trash restore using a direct entry lookup, including entries older than the newest 200. |
| `3dfe0fc66` | Ported the shared bot profile's edit access requirement. |
| `bd09c4e54` | Ported credential redaction before Claude exit errors enter a conversation. |
| `7582643a6` | Ported fixed errors for unpassable process values in the retained Codex and MCP gate launch paths, including retry settlement. |
| `c8fc63632`, `7f885e5b2` | Existing local database deletion is transactional; backup copy already syncs each file. |
| `1e7844e56`, `caf0409eb`, `a15cb9306` | Mapped IPv6 checks already exist in this fork; the thread notes route is absent; Pi emits a generic early-exit error without stderr. |
| `98b772d72`, `9d2538165`, `8e911cee7`, `9f211e6df`, `917e400f4` | The affected upstream hosting, app settings, internal MCP and published page paths are absent or removed here. |

Vendor hosting and Boat integrations remain excluded. The affected local
checks passed: 100 renderer attachment and sign-in cases, 278 focused server
cases with one skip, a separate Claude redaction case, and 316 Codex and MCP
gate cases. The disposable fake-engine chat settled and returned its reply.

## Three-machine rehearsal — 30 December 2026 (UTC)

Fetched [`5750fe7e381b112063c25d7043d8aa8b7ceb625e`](https://github.com/milind-soni/OpenMausBot/commit/5750fe7e381b112063c25d7043d8aa8b7ceb625e)
from `milind-soni/OpenMausBot` and compared the 85 commits since `5b1412c98`
with the retained paths at fork base `14d756d2f` plus the local work in progress.

| Upstream | Decision |
| --- | --- |
| `e8e6b86cb`, `0468ec1f4` | Ported Windows device filename handling, original attachment matching and clear size errors for proxy-rejected composer and browser uploads. |
| `0acc719b9`, `12f6c87f9` | Ported full-width file identities to log readers and split UTF-8 decoding to fake engines. Existing numeric sentinel offsets remain readable. |
| `3e7e5fb43`, `a611f70e7` | Adapted quota wording and embedded 429 handling. A partial reply or an executed tool prevents replay. |
| `6e2d30070` | Verified stored memory after writing, returned the saved revision and guarded archive retries. This fork has no corresponding thread-notes module. |
| `b10be6c11` | Scoped browser instructions to turns that actually have the built-in browser. Kept the shared VPS guidance separate. |
| `e67d391b2`, `6c35eb751`, `88a5ff164`, `ec19d65df` | The local ACP reader already dispatches only newline-terminated frames. The upstream all-bots marker, Antigravity skill stager and Responses driver are absent here. |
| `f107994a1`, `b2f3b9969`, `22143dcce`, `f1594a789` | The newer computer-call gate and driver changes depend on a different bridge and desktop image. Retained the fork's worker checks and pinned Cua build for this rehearsal. |
| Other changes | Kept vendor hosting, Boat, hosted transfers, store pairing and release bumps out of the fork. The new outbox protocol, suggestions, ACP UI, research, terminal, file browser and performance work require separate feature review. |

The focused renderer, driver, file, memory, browser and prompt checks passed.
The isolated fake-engine chat settled with the expected reply.

## Local voice verification — 31 December 2026 (UTC)

Fetched `milind-soni/OpenMausBot` at `e1db4f961b5a0969170d47a5d55ca2e862620e99`
and compared the seven first-parent changes since `5750fe7e3` with `14d756d2f`
and the working tree. Adapted `388a1ecec` and `1e7e135e9` to ignore empty
handoff questions and bound default parsing. Adapted `64305da40` to mask
echoed command arguments in the retained MCP tool metadata. This probe
already discards stderr. Tool budgeting retains all names here. The newer
display driver, workflow portfolio, upload parts, OAuth refresh queue,
outbox, feedback classifier and hosted account paths differ or are absent.
Kept the pinned desktop runtime and excluded hosting, Boat and new features.

The three affected test files passed all 125 checks.

## Windows waveform follow-up — 31 December 2026 (UTC)

Compared `milind-soni/OpenMausBot` at `9511d44e2f126079431de169c1a11dc1a2e44b23`
with `60454527e` and the working tree. Both changes since `e1db4f961` concern
test fixtures. This fork reads the fake Codex instructions directly from
the environment and has no file read racing a startup notification
(`52c59e916`). Its computer queue test reads each launch in order and
checks resumed work in the runtime database, so it never reads the shared
launch file after the two bots resume (`614ffff1d`). Neither fix applies.

## Windows voice release follow-up — 2 January 2027 (UTC)

Fetched `milind-soni/OpenMausBot` main at
`56ae394b03875f6b760fe5df04fbd5855b2f4022` and compared its 39
first-parent changes (974 commits in total) since `9511d44e2` with this fork
at `60454527e` and the `0.1.163` working tree. No upstream branch was merged.

| Upstream fix | Decision |
| --- | --- |
| `331e20c93`, `351b1fcd4` | Updated the retained server and broker to `ws` 8.23.4, the CSV reader to Papa Parse 5.7.2, and the packaged updater's `js-yaml` to 4.3.3. Rebuilt the checked-in updater bundle. |
| `cc4ced12e`, `9fe05f9e2` | Adapted transient retry after an earlier tool call and embedded 5xx errors to this fork's OpenAI-compatible driver. An explicit invalid-request envelope, cancellation, out-of-room error or streamed output stays terminal. Earlier tool effects are not replayed. |
| `a8d2a0d7a`, `739eed64e` | Adapted the scrim guard to the retained routine, webhook and new-automation editors. A stray press keeps a written request and its focus. |
| `ed9038013` | Adapted the desktop server's 16-thread libuv pool, retaining a user-set size and keeping the desktop default out of programs the server starts. |
| `fc81583bb`, `56ae394b0`, `60c16c7d1` | The upstream draft and memory fixes use newer answer, inbox and memory components. This fork still has a question card but not those supporting contracts; the larger state migration is not included in the voice release and is not claimed fixed here. |
| Other first-parent changes | New hosted, routing, window, ACP, outbox, automation and release features require their own compatibility review. Removed vendor hosting and Boat integrations stay excluded. |

Focused OpenAI-compatible driver, Electron launch and automation editor checks
passed. The `0.1.163` release matrix runs in CI after the branch push.
