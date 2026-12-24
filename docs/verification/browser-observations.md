# Browser observations and working context

## Verify in isolation

Use the [isolated fixture](README.md) and its temporary home. These checks
use simulated desktop and provider responses. They need no real VPS, account
or website.

```sh
pnpm exec vitest run server/shared-vps-gateway.test.ts server/shared-vps-browser.test.ts server/shared-vps-seat.test.ts
pnpm exec vitest run server/turn-optimization.test.ts server/drivers/openai-chat-turn.test.ts server/tool-summary.test.ts server/usage-trace/recorder.test.ts
pnpm exec vitest run server/context-continuity.test.ts server/context-compaction.e2e.test.ts server/tool-results.e2e.test.ts
```

The gateway test runs one preparation, opens an assigned browser, inspects
the window five times and verifies its foreground title. A text-capable
driver with reliable state should report six text observations and zero
images. A stale owner, changed target or unverified page must fail. Ambiguous
desktop state or a handover checkpoint requires a fresh visual observation.
When the driver supports the option, an omitted `include_screenshot` prefers
text and permits one window-image fallback on an empty result. Explicit
`false` disables that fallback. Request `true` for a fresh window image
when deciding where to click.

For a measurement during a shared desktop turn, call
`get_shared_desktop_status` with `include_diagnostics: true`. The status
read does not capture the screen. The counters cover that turn only. Keep
a provider continuation separate when comparing runs.

## Interpret local records

A completed turn can carry an `optimization` object in the [usage ledger](usage-ledger.md).
Missing fields mean the relevant observation was unavailable.

| Field | What is measured |
| --- | --- |
| `desktop.preparations`, `desktop.desktopReads`, `desktop.windowReads` | Preparation checks, full desktop observations and driver window reads. A window fallback adds a second read. |
| `desktop.requested`, `desktop.captured`, `desktop.reused` | Image requests including driver defaults, fresh image blocks received from the driver, and blocks served from a cached or shared capture. A capture discarded after an ownership change can still count. |
| `desktop.imagesReturned`, `desktop.reasons` | Image blocks in the gateway's actual replies, and a breakdown of fresh captures by operation. The user's live preview is excluded. |
| `desktop.preview` | Live frames requested, captured and reused by this turn's preview poller through the time usage was recorded. Independent viewer requests outside the turn are excluded. Preview alone never grants desktop input. |
| `desktop.foregroundChecks`, `desktop.foregroundConfirmed` | Admitted foreground checks and confirmed page matches. A background snapshot cannot confirm a visible page. |
| `delivery.imagesSubmitted` | Tool images included in successful requests observed by the chat-completions driver, including resends of an image. Native providers can manage their own image delivery. |
| `results` | Text bytes before and after filtering, maximum text-block size, detected inline image strings, typed images and shortened or repeated observations on supported paths. |
| `sectionBytes`, `delivery` | Instruction byte counts by section and provider delivery mode. Context bytes measure the temporary instruction body only. |

Step spans can contain up to 64 usage samples. Claude reports calls.
Codex reports changes to cumulative usage. Some ACP providers expose only
context sizes between the start and final totals. A sample may represent
a provider update covering several operations. Use `growth` with
`toolsStarted` to locate changes. It cannot establish the exact token cost
of a single tool. Tool spans distinguish result text size from the
provider's potentially shorter preview. None of the new counters contains
an image, page text, tool arguments or prompt text.

## Context safeguards

A warm session can reuse instructions or receive just the changed
temporary sections. Permission or memory changes, removed sections and
new sessions require a full applicable update. The receipt records
fingerprints. A changed provider session or lost receipt cannot establish
delivery of earlier rules.

[Saved observations](tool-results.md) can be searched without repeating
the action. The chat-completions driver can replace superseded tool images
in its outgoing messages while preserving user attachments. Providers
that control their own history can retain older observations. OpenBot
cannot inspect or rewrite those private histories.

[Conversation compaction](context-compaction.md) keeps the original
transcript. Automatic compaction uses the existing context budget. A
protected request stays outside the fold while its latest task is pending.
If the older safeguards would exceed the summary budget, OpenBot skips
that automatic fold before calling any configured summary helper.
Manual compaction uses bounded excerpts. Earlier restrictions, task
records and uncertain outcomes are historical evidence. Check the original
conversation for details before acting on an incomplete record.
