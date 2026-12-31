# Index suite read-only triage — 3 December2026

Source: current release checkout; server/index.test.ts and server/routes/config.ts byte-identical to71fed9aa (git diff exit0). Full active run summary:322tests/41fail,421242ms. File contains failure names only, not final detailed assertion traces. No additional test execution or repo edits performed for this triage.

Classification:32 immediate Boat-config setup/expectation conflicts; nine other failure categories are listed separately below (one is a later direct-only Boat leg). Exact software root causes remain unresolved where stated. These are not claimed environmental/native prerequisite failures. Unix socket support is proven in this executor; load as a cause is speculative.

Any correction requires assigned ownership, exact failing assertion evidence, retained assertions, independent review, focused execution and broader gates. Removed-provider tests must prove refusal; retained local features need supported synthetic fixtures. Never restore Boat, lower upload/security limits or erase retained coverage.

## 1. restores a live unanswered provider question after a server restart
- Source: server/index.test.ts:1334
- Classification: Unresolved software/test failure.
- Evidence / next correction: Standalone restart server, synthetic question via actual broker, wait and persistence assertions at1390-1490. Summary-only log has no failing assertion/trace yet. Retain restoration and no-autoanswer assertions; obtain final diagnostic before changing anything. Legitimate sockets work here.

## 2. refuses a second live server that shares the same data directory
- Source: server/index.test.ts:1692
- Classification: Unresolved software/test or executor timing.
- Evidence / next correction: Contender server and5s POSIX deadline at1692-1724; no final trace yet. Could be startup/load but not established. Preserve refusal, nonzero exit, lease message and original server health assertions; inspect child stderr/identity before any adjustment.

## 3. clears an explicit computer to Auto and refuses passive Auto Boat provisioning
- Source: server/index.test.ts:3265
- Classification: Mixed Auto routing test blocked by removed provider.
- Evidence / next correction: 3268 box token expects200 before Auto assertions. Keep clear explicit computer->Auto and malformed destination assertions without Boat setup; independently assert passive Auto never provisions and explicit removed cloud request failsclosed with no Boat calls.

## 4. creates team computers only with consent, retains failed creates, and assigns safely
- Source: server/index.test.ts:3335
- Classification: Removed team provisioning contract plus retained consent.
- Evidence / next correction: 3344 box token expects200. Preserve consent/scope/idempotency/access protections on supported self-hosted team computer fixture; separately assert removed Boat provisioning cannot proceed even with consent.

## 5. shares one team computer across direct and room turns without overriding explicit destinations
- Source: server/index.test.ts:3457
- Classification: Retained team surface routing with removed provisioning fixture.
- Evidence / next correction: 3487 box token expects200. Migrate shared fixture to supported local/VPS target preserving direct/room routing, explicit off, viewer/control and no shared deletion assertions.

## 6. queues computer waiters in arrival order and estimates the wait only from history
- Source: server/index.test.ts:3613
- Classification: Retained queue/parking contract with removed provisioning fixture.
- Evidence / next correction: Own box token property sent expecting200 before lifecycle assertions; routes/config.ts228 returns410 before any Boat validation. Do not restore provider. Replace removed-specific expectations with410/refusal/no network/no credential persistence/no resource mutation checks. Where test protects retained ownership/concurrency/deletion/queue contracts, port that scenario to explicit synthetic self-hosted VPS/local VM and keep its ownership/no-replay/no-shared-delete assertions. Independent retained paths remain unqualified until run. Queue FIFO, historical estimates, parking/resume and no repeated goal step are retained requirements, so skipping/removing these tests is not acceptable.

## 7. parks the turn at the wait ceiling and resumes when the computer frees
- Source: server/index.test.ts:3694
- Classification: Retained queue/parking contract with removed provisioning fixture.
- Evidence / next correction: Own box token property sent expecting200 before lifecycle assertions; routes/config.ts228 returns410 before any Boat validation. Do not restore provider. Replace removed-specific expectations with410/refusal/no network/no credential persistence/no resource mutation checks. Where test protects retained ownership/concurrency/deletion/queue contracts, port that scenario to explicit synthetic self-hosted VPS/local VM and keep its ownership/no-replay/no-shared-delete assertions. Independent retained paths remain unqualified until run. Queue FIFO, historical estimates, parking/resume and no repeated goal step are retained requirements, so skipping/removing these tests is not acceptable.

## 8. routes a goal run around a member parked at the computer wait ceiling and never runs that step again
- Source: server/index.test.ts:3882
- Classification: Retained queue/parking contract with removed provisioning fixture.
- Evidence / next correction: Own box token property sent expecting200 before lifecycle assertions; routes/config.ts228 returns410 before any Boat validation. Do not restore provider. Replace removed-specific expectations with410/refusal/no network/no credential persistence/no resource mutation checks. Where test protects retained ownership/concurrency/deletion/queue contracts, port that scenario to explicit synthetic self-hosted VPS/local VM and keep its ownership/no-replay/no-shared-delete assertions. Independent retained paths remain unqualified until run. Queue FIFO, historical estimates, parking/resume and no repeated goal step are retained requirements, so skipping/removing these tests is not acceptable.

## 9. blocks bot-scoped Boat lifecycle changes after a direct turn claims the bot
- Source: server/index.test.ts:4063
- Classification: Removed Boat lifecycle setup/contract mismatch.
- Evidence / next correction: Own box token property sent expecting200 before lifecycle assertions; routes/config.ts228 returns410 before any Boat validation. Do not restore provider. Replace removed-specific expectations with410/refusal/no network/no credential persistence/no resource mutation checks. Where test protects retained ownership/concurrency/deletion/queue contracts, port that scenario to explicit synthetic self-hosted VPS/local VM and keep its ownership/no-replay/no-shared-delete assertions. Independent retained paths remain unqualified until run.

## 10. blocks bot-scoped Boat lifecycle changes while the bot owns a room turn
- Source: server/index.test.ts:4126
- Classification: Removed Boat lifecycle setup/contract mismatch.
- Evidence / next correction: Own box token property sent expecting200 before lifecycle assertions; routes/config.ts228 returns410 before any Boat validation. Do not restore provider. Replace removed-specific expectations with410/refusal/no network/no credential persistence/no resource mutation checks. Where test protects retained ownership/concurrency/deletion/queue contracts, port that scenario to explicit synthetic self-hosted VPS/local VM and keep its ownership/no-replay/no-shared-delete assertions. Independent retained paths remain unqualified until run.

## 11. lists sanitized cloud computers and requires explicit safe lifecycle actions
- Source: server/index.test.ts:4183
- Classification: Removed Boat lifecycle setup/contract mismatch.
- Evidence / next correction: Own box token property sent expecting200 before lifecycle assertions; routes/config.ts228 returns410 before any Boat validation. Do not restore provider. Replace removed-specific expectations with410/refusal/no network/no credential persistence/no resource mutation checks. Where test protects retained ownership/concurrency/deletion/queue contracts, port that scenario to explicit synthetic self-hosted VPS/local VM and keep its ownership/no-replay/no-shared-delete assertions. Independent retained paths remain unqualified until run.

## 12. deletes a bot-owned Boat automatically even after the bot changes destination
- Source: server/index.test.ts:4306
- Classification: Removed Boat lifecycle setup/contract mismatch.
- Evidence / next correction: Own box token property sent expecting200 before lifecycle assertions; routes/config.ts228 returns410 before any Boat validation. Do not restore provider. Replace removed-specific expectations with410/refusal/no network/no credential persistence/no resource mutation checks. Where test protects retained ownership/concurrency/deletion/queue contracts, port that scenario to explicit synthetic self-hosted VPS/local VM and keep its ownership/no-replay/no-shared-delete assertions. Independent retained paths remain unqualified until run.

## 13. keeps a deletion target that changes during slow cloud cleanup
- Source: server/index.test.ts:4338
- Classification: Removed Boat lifecycle setup/contract mismatch.
- Evidence / next correction: Own box token property sent expecting200 before lifecycle assertions; routes/config.ts228 returns410 before any Boat validation. Do not restore provider. Replace removed-specific expectations with410/refusal/no network/no credential persistence/no resource mutation checks. Where test protects retained ownership/concurrency/deletion/queue contracts, port that scenario to explicit synthetic self-hosted VPS/local VM and keep its ownership/no-replay/no-shared-delete assertions. Independent retained paths remain unqualified until run.

## 14. keeps the bot while an owned Boat deletion is pending and finishes on retry
- Source: server/index.test.ts:4405
- Classification: Removed Boat lifecycle setup/contract mismatch.
- Evidence / next correction: Own box token property sent expecting200 before lifecycle assertions; routes/config.ts228 returns410 before any Boat validation. Do not restore provider. Replace removed-specific expectations with410/refusal/no network/no credential persistence/no resource mutation checks. Where test protects retained ownership/concurrency/deletion/queue contracts, port that scenario to explicit synthetic self-hosted VPS/local VM and keep its ownership/no-replay/no-shared-delete assertions. Independent retained paths remain unqualified until run.

## 15. keeps a bot when its Boat provider is unavailable and fences deletion races
- Source: server/index.test.ts:4462
- Classification: Removed Boat lifecycle setup/contract mismatch.
- Evidence / next correction: Own box token property sent expecting200 before lifecycle assertions; routes/config.ts228 returns410 before any Boat validation. Do not restore provider. Replace removed-specific expectations with410/refusal/no network/no credential persistence/no resource mutation checks. Where test protects retained ownership/concurrency/deletion/queue contracts, port that scenario to explicit synthetic self-hosted VPS/local VM and keep its ownership/no-replay/no-shared-delete assertions. Independent retained paths remain unqualified until run.

## 16. keeps the bot owner while Boat creation recovery is unresolved
- Source: server/index.test.ts:4546
- Classification: Removed Boat lifecycle setup/contract mismatch.
- Evidence / next correction: Own box token property sent expecting200 before lifecycle assertions; routes/config.ts228 returns410 before any Boat validation. Do not restore provider. Replace removed-specific expectations with410/refusal/no network/no credential persistence/no resource mutation checks. Where test protects retained ownership/concurrency/deletion/queue contracts, port that scenario to explicit synthetic self-hosted VPS/local VM and keep its ownership/no-replay/no-shared-delete assertions. Independent retained paths remain unqualified until run.

## 17. finds and deletes a remembered Boat even while account LIST omits it
- Source: server/index.test.ts:4622
- Classification: Removed Boat lifecycle setup/contract mismatch.
- Evidence / next correction: Own box token property sent expecting200 before lifecycle assertions; routes/config.ts228 returns410 before any Boat validation. Do not restore provider. Replace removed-specific expectations with410/refusal/no network/no credential persistence/no resource mutation checks. Where test protects retained ownership/concurrency/deletion/queue contracts, port that scenario to explicit synthetic self-hosted VPS/local VM and keep its ownership/no-replay/no-shared-delete assertions. Independent retained paths remain unqualified until run.

## 18. carries a Full bot's access across engines silently, and keeps Custom bots on Codex
- Source: server/index.test.ts:5515
- Classification: Unresolved software/test failure.
- Evidence / next correction: Isolated Full/Custom engine-selection fixture5515 onward, actual CLI/turn waits. No box setup. Preserve access isolation/model restrictions and inspect final diagnostic; do not infer socket cause.

## 19. buzzes when a turn dies before it can start
- Source: server/index.test.ts:6178
- Classification: Retained notification test blocked by stale setup.
- Evidence / next correction: 6183 clears box expecting200, but receives410. Replace removed-cloud failure trigger with deterministic retained unavailable CLI or isolated VPS prerequisite; preserve startup-failure notification/root/single-error assertions.

## 20. shows a card continuation that cannot start as the root's failed turn, without buzzing twice
- Source: server/index.test.ts:6214
- Classification: Retained continuation test blocked by stale setup.
- Evidence / next correction: 6218 clears box expecting200. Replace later removed-cloud dispatch trigger with retained deterministic failure; keep root card continuation, failed turn and single-buzz assertions.

## 21. supersedes an earlier pending credential card when the same key is asked for again
- Source: server/index.test.ts:6615
- Classification: Retained credential test blocked by stale setup.
- Evidence / next correction: 6618 clears box expecting200 before credential work. Remove obsolete box setup/cleanup; preserve supersession, stale dismiss409 and fresh dismiss assertions.

## 22. leaves the earlier pending credential card actionable when the fresh card append fails
- Source: server/index.test.ts:6663
- Classification: Retained credential test blocked by stale setup.
- Evidence / next correction: 6666 clears box expecting200. Remove obsolete box setup/cleanup; retain append failure injection and old-card actionability assertions.

## 23. reports a failed routine once, not twice
- Source: server/index.test.ts:7076
- Classification: Retained routine test blocked by stale setup.
- Evidence / next correction: 7082 clears box expecting200 and uses removed cloud dispatch. Use retained deterministic provider-error fixture; keep exactly-one routine-failed notification, routine result and cleanup assertions.

## 24. answers the daily snapshot's computer counts from the real server, without and with a Boat account
- Source: server/index.test.ts:8066
- Classification: Mixed retained/removed test blocked by stale setup.
- Evidence / next correction: 8069 clears box expecting200; later expects configured Boat inventory/network call. Preserve daily snapshot usage and caching with retained local/self-hosted computer inventory; separately assert Boat always unconfigured and no provider calls.

## 25. refuses a box token the provider rejects, at the point of pasting
- Source: server/index.test.ts:8097
- Classification: Removed Boat credential contract.
- Evidence / next correction: 8099 expects provider-specific400 for pasted box token; retained contract410 pre-provider. Assert410, no token save/echo and no Boat network call for invalid, valid and empty inputs.

## 26. saves config keys write-only and reports booleans
- Source: server/index.test.ts:8110
- Classification: Retained credential property tested using removed credential.
- Evidence / next correction: 8114 saves box token expecting200. Test write-only behavior using supported key such as openaiImageApiKey, preserving configured booleans/disk persistence/no-echo assertions; separate box410.

## 27. keeps Boat resources attached while allowing a proven same-account token rotation
- Source: server/index.test.ts:8212
- Classification: Removed Boat lifecycle setup/contract mismatch.
- Evidence / next correction: Own box token property sent expecting200 before lifecycle assertions; routes/config.ts228 returns410 before any Boat validation. Do not restore provider. Replace removed-specific expectations with410/refusal/no network/no credential persistence/no resource mutation checks. Where test protects retained ownership/concurrency/deletion/queue contracts, port that scenario to explicit synthetic self-hosted VPS/local VM and keep its ownership/no-replay/no-shared-delete assertions. Independent retained paths remain unqualified until run.

## 28. replaces a rejected Boat key without losing remembered computers (provisioned=false)
- Source: server/index.test.ts:8245
- Classification: Removed Boat lifecycle setup/contract mismatch.
- Evidence / next correction: Own box token property sent expecting200 before lifecycle assertions; routes/config.ts228 returns410 before any Boat validation. Do not restore provider. Replace removed-specific expectations with410/refusal/no network/no credential persistence/no resource mutation checks. Where test protects retained ownership/concurrency/deletion/queue contracts, port that scenario to explicit synthetic self-hosted VPS/local VM and keep its ownership/no-replay/no-shared-delete assertions. Independent retained paths remain unqualified until run.

## 29. replaces a rejected Boat key without losing remembered computers (provisioned=true)
- Source: server/index.test.ts:8245
- Classification: Removed Boat lifecycle setup/contract mismatch.
- Evidence / next correction: Own box token property sent expecting200 before lifecycle assertions; routes/config.ts228 returns410 before any Boat validation. Do not restore provider. Replace removed-specific expectations with410/refusal/no network/no credential persistence/no resource mutation checks. Where test protects retained ownership/concurrency/deletion/queue contracts, port that scenario to explicit synthetic self-hosted VPS/local VM and keep its ownership/no-replay/no-shared-delete assertions. Independent retained paths remain unqualified until run.

## 30. retires a journaled Boat proven gone before clearing and later restoring credentials
- Source: server/index.test.ts:8285
- Classification: Removed Boat lifecycle setup/contract mismatch.
- Evidence / next correction: Own box token property sent expecting200 before lifecycle assertions; routes/config.ts228 returns410 before any Boat validation. Do not restore provider. Replace removed-specific expectations with410/refusal/no network/no credential persistence/no resource mutation checks. Where test protects retained ownership/concurrency/deletion/queue contracts, port that scenario to explicit synthetic self-hosted VPS/local VM and keep its ownership/no-replay/no-shared-delete assertions. Independent retained paths remain unqualified until run.

## 31. dispatches the conversation's pinned computer on the bot's own engine, and previews that same surface
- Source: server/index.test.ts:8342
- Classification: Mixed routing test blocked by removed provider.
- Evidence / next correction: 8350 saves box expecting200; rest tests local/pinned surface plus Boat cloud readiness. Rebuild around synthetic retained VPS/local desktop, preserve pinned thread/own-engine/preview/authorization/no-cross-surface assertions; Boat gets refusal/no launch tests.

## 32. excludes new Boat turns, lifecycle actions, and bot deletion while a token change validates
- Source: server/index.test.ts:8405
- Classification: Removed Boat lifecycle setup/contract mismatch.
- Evidence / next correction: Own box token property sent expecting200 before lifecycle assertions; routes/config.ts228 returns410 before any Boat validation. Do not restore provider. Replace removed-specific expectations with410/refusal/no network/no credential persistence/no resource mutation checks. Where test protects retained ownership/concurrency/deletion/queue contracts, port that scenario to explicit synthetic self-hosted VPS/local VM and keep its ownership/no-replay/no-shared-delete assertions. Independent retained paths remain unqualified until run.

## 33. rejects a Boat token change while create and rename own the lifecycle lane
- Source: server/index.test.ts:8439
- Classification: Removed Boat lifecycle setup/contract mismatch.
- Evidence / next correction: Own box token property sent expecting200 before lifecycle assertions; routes/config.ts228 returns410 before any Boat validation. Do not restore provider. Replace removed-specific expectations with410/refusal/no network/no credential persistence/no resource mutation checks. Where test protects retained ownership/concurrency/deletion/queue contracts, port that scenario to explicit synthetic self-hosted VPS/local VM and keep its ownership/no-replay/no-shared-delete assertions. Independent retained paths remain unqualified until run.

## 34. cards asks when Claude's reviewer never started and remembers an exact configured MCP read
- Source: server/index.test.ts:8948
- Classification: Unresolved software/test failure.
- Evidence / next correction: 8948 onward configured synthetic MCP and real permission broker; no box setup. Guard/manual reviewer and configured MCP exact-read memory assertions must remain. Full failure trace unavailable; no conclusion about policy vs fixture.

## 35. returns the correct browser upload result for 'size'
- Source: server/index.test.ts:9935
- Classification: Confirmed stale upload threshold; additional stale runtime error copy.
- Evidence / next correction: 9930 size25MiB+1 while FILE_MAX_BYTES=100MiB(shared/upload-limits.ts4); browser-upload.ts96 compares100MiB but error string says25MiB. Keep100MiB acceptance; use100MiB+1 refusal and align truthful message, add boundary coverage. Do not lower limit. Actual summary lacks final assertion trace.

## 36. resolves the same computer paragraph in the settings preview and direct turns
- Source: server/index.test.ts:10117
- Classification: Retained local prompt test with removed Boat leg.
- Evidence / next correction: 10117 parameterized direct/room. Local VM parity assertions precede direct-only box token/Boat paragraph leg around10160. Preserve all local/room parity; replace Boat leg with explicit unavailable/no provider dispatch assertions or retained VPS parity. This is ninth non-immediate-setup category but still contains Boat mismatch.

## 37. rechecks profile use after awaited provider validation before deleting it
- Source: server/index.test.ts:10363
- Classification: Retained concurrency test depends on removed validation.
- Evidence / next correction: 10377 patch combines box_slow and browserProfiles:[]; routes/config228 returns410 before provider validation. Replace Boat gate with supported deterministic validation gate; preserve late active-profile recheck409 and unchanged saved profile. Avoid sleeps.

## 38. removes the exact managed VPS computer with its bot
- Source: server/index.test.ts:10686
- Classification: Unresolved managed-VPS software/test failure.
- Evidence / next correction: 10686 expects own container exact-ID delete and bot disappearance. Synthetic docker program at409-425 implements container ls/inspect/rm. Current delete caller index9200-9232 and vps inventory646-716 require verified identity. Do not weaken ownership or delete shared guest. Inspect final trace and exact synthetic label/name/ID/profile match before correction; cause not established.

## 39. serves the grant editor's tool inventory grouped by service
- Source: server/index.test.ts:12396
- Classification: Unresolved inventory mismatch; explicit synthetic optional broker.
- Evidence / next correction: 12396 clears personal Composio key then expects grouped gmail/slack/highlevel inventory. Test explicitly configures loopback broker via OMB_COMPOSIO_BROKER_URL/TOKEN1237-1238; this is not evidence default managed broker must be restored. Need final actual diff (possibly highlevel presence); preserve optional configured source and grouping/description bounds, never enable default broker.

## 40. previews the system prompt the model will see, section by section
- Source: server/index.test.ts:13434
- Classification: Confirmed stale persona byte expectation; possible subsequent assertions unresolved.
- Evidence / next correction: 13443 expected persona bytes78, exact expected OpenBot string is74UTF8 bytes; system-prompt57 builds same text. Correct expected bytes via Buffer.byteLength of intended expected string, preserving content/total/tokens/computer/sign-in checks. Final failure trace unavailable, so subsequent assertions not yet qualified.

## 41. rejects overlapping provider configuration writes
- Source: server/index.test.ts:14088
- Classification: Retained config concurrency test depends on removed validation.
- Evidence / next correction: 14089 uses box_slow pending write and30ms delay, then expects instance write409. Actual box mutation fails410 immediately. Gate retained asynchronous provider validation deterministically and preserve overlap409/settled write behavior; do not restore Boat or add sleep.
