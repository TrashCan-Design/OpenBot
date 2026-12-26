# OpenBot regression map

**0.1.159 · 26 December 2026** · [Release handoff](handoff.txt) · [Test setup](docs/verification/README.md)

Use this page to select checks after a change. An old report is evidence of
what to test. Reproduce a suspected regression on the current branch before
assigning it a status. Report new findings with name, file, short description
and importance, then wait for the owner's approval to implement them.

## Current bug round

These are the corrections in application commit `d0d5fcfee`. See section 10 of
the handoff for the actual scope and limitations of the Linux runs.

| Report | Expected behavior | Focused check |
| --- | --- | --- |
| Search visibility | Emit one span for a matching native search. Usage samples alone cannot establish a search. | `server/drivers/codex-search-events.test.ts` |
| 1 · Private environment | Accept missing snapshot metadata only on eligible managed turns. Preserve strict proof on scoped or sensitive mounts. | `server/drivers/codex.test.ts` |
| 2 · Computer schemas | Apply byte and count controls to advertised tools on local, container and shared paths. Preserve validation at dispatch. | `server/computer-tool-list.test.ts`, `server/shared-vps-proxy.test.ts` |
| 3 · VPS readiness | Bound each stage and avoid overlapping status polls. | `server/vps-readiness.test.ts`, `src/components/SharedVpsDesktopControls.test.ts` |
| 4 · Resumed counters | Bind counters to the correct native session. Handle coalesced usage without charging history. | `server/drivers/codex-turn-usage.test.ts` |
| 5 · Provider budgets | Check ACP and Muse discovery, both Antigravity paths and Claude limits. Measure serialized definitions. | `server/drivers/turn-mcp.test.ts`, `server/drivers/antigravity.test.ts`, `server/drivers/claude.test.ts` |
| 6 · Startup | Distinguish chat and instance readiness. Reconcile live updates, including deletions, with pending snapshots. | `src/state/store.test.ts`, `src/lib/usage-snapshot.test.ts` |
| 7 · Preview | Clear refreshing state when polling pauses or the preview becomes inactive. | `src/components/useCloudPreview.test.ts` |
| 8 · Direct chat | Keep a 4,000-byte minimum schema budget after function wrapper overhead. | `server/drivers/chat-mcp-tools.test.ts` |
| 9 · Directory refresh | Retain the previous complete catalog until a valid replacement arrives. | `server/mcp-gate.test.ts` |

## Earlier review coverage

The original review stopped after 20 findings. The later 0.1.145 work covered
24 findings and a review of removed tests. See [release history](inference.txt)
for the follow-up. The following groups refer to the original numbering below.
They are starting points for verification, without a claim that every historical
scenario was run again for 0.1.159.

| Rows | Preserve | Start with |
| --- | --- | --- |
| 1–2 | Secret cleanup and recoverable workspaces, Dockerfile stdin on a cold build | `server/shared-user-profile.e2e.test.ts`, `server/vps-computer.runner.test.ts` |
| 3–6 | Correct effective surface, audience, paired viewer and lease on every read | `server/routes/desktop-viewer.test.ts`, `server/desktop-viewer-targets.test.ts` |
| 7–13 | Private identity, retirement, cleanup retries and model discovery ownership | `server/harness/registry-acp-retirement.test.ts`, `server/drivers/antigravity-lifecycle.test.ts` |
| 14–15 | Named guest capacity, idle handling and restart recovery | `server/local-vm-inventory.test.ts`, `server/computer-idle.test.ts` |
| 16 | Retire only the matching browser generation | `server/browser-lifecycle-cleanup.test.ts` |
| 17 | One startup deadline and bounded readiness checks | `server/vps-computer.test.ts`, `server/vps-readiness.test.ts` |
| 18–20 | Correct close identity, genuine unmount and leased viewer fixtures | `src/components/DesktopViewer.test.ts`, `scripts/verify-desktop-viewer.test.ts` |

## Archive · Original Astra findings before the 0.1.145 repairs

The descriptions and estimates below belong to the initial source review.
Some were never independently reproduced during that review.

| # | Name | Severity | Brief description | Fix in brief | Original estimate |
|---|---|---|---|---|---|
| 1 | Populated profile deletion gets stuck | High | Normal workspace contents—symlinks, differing ownership or over 1,024 entries—can prevent profile deletion after its guest has already been removed. | Separate workspace cleanup from secret-state cleanup; safely stream deletion or explicitly retain the workspace. | 4–8 hours |
| 2 | Fresh VPS image build receives no Dockerfile | High | The native VPS runner drops stdin options. A fresh VPS receives an empty `docker build … -` input. | Forward the complete runner options, including Dockerfile input; test a cold-image build. | 1–2 hours |
| 3 | Shared/pool Local VM viewer rejected | High | The host panel now supplies bot leases, but the viewer route rejects leased shared/pool targets under its phone-only restriction. | Distinguish host physical-seat authority from Companion access; preserve phone restrictions. | 3–5 hours |
| 4 | Cloud → VM retains the wrong viewer backend | High | Saved `cloudBackend: "vps"` can make lease validation reject a valid local VM after switching destinations. | Derive authority from the effective task surface and actual target, including subsequent rechecks. | 3–5 hours |
| 5 | Paired Electron cannot open local native VM | High | Its panel disables VM access, and its native helper always calls the cloud join endpoint. The passing fixture uses the local VM endpoint directly. | Implement explicit VM/resolved-Auto routing and the correct join/screenshot contracts in the paired renderer. | 4–7 hours |
| 6 | Queryless screenshot skips audience checks | High | Omitting `threadId` can let a private task receive pixels from its bot’s shared team-profile desktop. | Resolve the actual thread unconditionally; recheck audience and assignment before returning pixels. | 2–4 hours |
| 7 | Failed ACP shutdown cannot recover | High | Once the client’s cached shutdown promise returns false, subsequent cleanup attempts reuse that false result indefinitely. | Retry unconfirmed retirement while keeping concurrent attempts single-flight. | 1–2 hours |
| 8 | Failed config reload leaves old engine active | High | General config PATCH saves changed launch settings before authentication cleanup. If cleanup fails, the old runtime remains attached; repeating the same PATCH may not reconcile it. | Retire affected authentication before committing, or retain a gated, retryable reconciliation state. | 2–4 hours |
| 9 | Windows credential privacy is unchecked | High | Ownership/permission checks are skipped when `process.getuid` is unavailable; shared Windows ACLs can pass as private storage. | Verify effective Windows ownership/ACLs, or refuse metadata when privacy cannot be established. | 3–6 hours |
| 10 | Model refresh escapes account retirement | High | Refresh-models creates a separate authenticating ACP process that disposal does not own or await. It may outlive account removal/reload. | Track and cancel model discovery as an instance-owned operation; await retirement before removal. | 3–5 hours |
| 11 | Disposal skips independent cleanup | High | A metadata cleanup failure skips authentication and engine disposal; an authentication failure skips engine disposal. The registry may already have forgotten the instance. | Attempt all independent cleanup and retain a retryable retiring instance until completion. | 3–5 hours |
| 12 | Child-tree cleanup can report false success | High | An exited leader can be treated as proof that descendants stopped, releasing process slots and profile barriers while descendants remain alive. | Establish reliable lifetime containment/ownership, or quarantine whenever retirement cannot be proved. | 1–3 days |
| 13 | Stale AGY identity survives profile changes | High | Persisted startup snapshots and the short registry cache can expose an old account email without validating the current profile. | Remove unvalidated AGY identity from persisted seeds and revalidate account binding on live reads. | 1.5–3 hours |
| 14 | Named guests bypass VM capacity limits | Medium | Profile-derived VMs bypass ordinary provisioning limits and are absent from bot-only inventory counts. | Count deduplicated physical targets and serialize capacity checks with creation. | 3–5 hours |
| 15 | Named guests miss idle/restart recovery | Medium | Named-profile starts bypass ordinary idle bookkeeping, and startup recovery does not enumerate their targets. | Register activity/idle handling centrally and recover profile-owned targets after restart. | 2–4 hours |
| 16 | Stopped Chrome leaves profile falsely busy | Medium | An acknowledged Chrome close leaves its session-map entry, blocking profile deletion or engine switching. | Remove the matching generation after confirmed closure and check actual liveness. | 1.5–3 hours |
| 17 | Production readiness exceeds its stated budget | Medium | Initial status probes run before the new 60-second deadline begins, allowing a probe window plus another minute. | Use one deadline across the initial probe, startup and subsequent readiness checks. | 2–4 hours |
| 18 | Sign-in buttons use obsolete window identity | Medium | Done/Cancel and some hand-back callers close by bot ID, while new windows require a captured context ID. A window or lease can remain active. | Close the matching bot/thread capture by generation; test replaced and simultaneous viewers. | 2–4 hours |
| 19 | StrictMode prematurely releases viewer lease | Medium | Development StrictMode’s mount-cleanup probe triggers a real lease release, breaking the newly opened standalone viewer. | Make genuine-unmount release cancellable and generation-aware; preserve page-exit release. | 1–2 hours |
| 20 | Default desktop verification path is outdated | Medium | The default verification scenario performs authenticated VPS joins without the leases now required by production. The passing native-profile scenario is separate. | Update that fixture to acquire/renew leases and use the current join/tunnel contract. | 2–4 hours |
