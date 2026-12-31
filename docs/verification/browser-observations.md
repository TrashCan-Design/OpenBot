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

For a return visit with a previously observed page title, pass the assigned
`window_id` and that title to `verify_visible_page`. If needed, the gateway
reads the assigned window with screenshots disabled, then verifies the
foreground process and title. An existing current read avoids a second driver
read. The same window permission and control checks apply. Inspect a new page
first to learn its title and content. A title match alone cannot establish its
contents.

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
| `delivery.stableSectionsChanged` | Names of stable instruction sections whose content or order changed since the last measured prompt for this bot and thread. An empty array also covers a first observation or a cold process. |
| `delivery.toolMenu` | Chat Completions only. `beforeBytes` and `listedBytes` measure serialized function definitions before and after the driver's local shaping. A remote proxy may already have shortened its list. `searched` counts servers offering a search directory. |
| `context.supplied` | Text bytes and image count supplied by OpenBot to the adapter. Separate transcript bytes appear only when supplied separately. |
| `context.lastChat`, `context.chatPasses` | The most recent successful Chat Completions request's content bytes by role, tool-call JSON bytes, image count and number of successful completions this turn. Excludes protocol framing, image bytes and hidden provider context. |
| `context.samples`, `context.peakTokens`, `context.largestIncrease` | Provider context updates, peak reported occupancy and largest positive increase between consecutive updates. An update can cover multiple operations. |
| `context.warnings` | Local flags for occupancy reaching 85% or an increase of at least both 4,096 tokens and 10% of the reported window. These flags persist through a later drop in occupancy and trigger no AI requests. |
| `cache` | `uncachedInput` and `hitPercent` use the provider's reported input and cached subset. Missing or inconsistent counters leave this field absent. |

For several turns with valid counters, divide the sum of cached input by
the sum of input for the same turns. The input total can include the same
context on many model passes. Compare the latest context occupancy separately.
Billing depends on the provider.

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
temporary sections. Availability, active routines and recent activity can
also be cleared individually. Permission or memory changes and new sessions
require a full applicable update. The receipt records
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

## Live browser actions

Run `pnpm exec vitest run server/agy/browser-live.test.ts server/browser-compact.test.ts server/shared-vps-gateway.test.ts`. These fixtures cover new element handles after a layout change, protected inputs, the assigned file picker, ambiguous matches, a lost submit response, independent receipt verification and screenshot-free reads. The compact responses keep the original structured data for local checks.

An isolated X11 run on 30 December used Cua Driver 0.37.0, Qutebrowser 2.5.4 and local HTML. The local harness mapped the fixture file URL to the approved test origin and simulated the gateway's browser selection and title check. Cua located and filled two fields. The accessibility reader confirmed focus and both values before the button click. The receipt check declined the unexpected trailing question mark on the result URL and succeeded with that exact URL approved, without another click. This run used no external account. Repeat on the shared VPS with its own Qutebrowser build and signed-in test destinations before relying on automatic submission.

A desktop observation alone does not validate an element token. In the assigned browser, read the window immediately before acting. A token must belong to the current window observation and control epoch. Use foreground delivery without mixing the token with coordinates or an element index. An action consumes the observation. When the driver supplies both structured controls and Markdown, only the structured controls establish visibility and enabled state.

The 40-button synthetic JSON case in `server/browser-compact.test.ts` shrank from 5,318 characters to 2,364 with the page text retained. Encoding just that text with tiktoken gave 1,462 to 872 tokens on `cl100k_base` and 1,463 to 872 on `o200k_base`. These figures apply to that tool result. They exclude other messages, model output and images. Native Markdown responses already use a shorter representation, so the savings vary. Measure a full turn with provider usage events before estimating cost.
