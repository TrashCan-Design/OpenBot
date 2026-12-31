# Main's private AGY dispatcher

On a standalone Linux coordinator, set `OPENBOT_ALWAYS_ON=1` and configure the primary laptop. To run without a laptop, explicitly set `OPENBOT_SERVER_ONLY=1` together with `OPENBOT_ALWAYS_ON=1` and leave both `OPENBOT_PRIMARY_DEVICE_ID` and `OPENBOT_PRIMARY_WORKER_KEY` unset. This mode permits the single owner to use Main and AGY without a laptop presence check. Enabling AGY in execution settings and approving each request are still required. Do not use this mode when a primary laptop controls placement.

Configure `OPENBOT_AGY_URL` with Second's literal HTTP Tailscale IP and port, such as `http://100.64.0.2:8798`. Set `OPENBOT_AGY_TOKEN_FILE` to an absolute, private, service-owned file. Use the TUN interface `tailscale0` on both hosts and private disk-backed temporary storage with room for the largest authorized file set. Keep AGY off in Settings until Second's process containment, account, tool restrictions and outbound controls have been verified on the actual machine.

## Owner requests

In a direct chat, open **Message actions** on your own saved message and select **Ask AGY**. Review the text and select **Include these attachments** only if you intend to send all listed files. Leave the question blank for a summary, or ask for a text response such as “Which deadlines conflict?” or “Draft a reply in Spanish.” Click **Send to AGY**. The same menu shows the task when you return. **Stop** requests cancellation. If the result is uncertain, **Check result** queries the existing attempt. The answer appears as an ordinary reply to the saved message.

The owner session needs the `agySummary` capability in the server configuration. For a preview, send `POST /api/agy` with `action` set to `inspect` and the three conversation IDs below. If a job already exists for this session, the response contains its status. Otherwise the preview contains the text, attachment display names and a revision. This request never queues work. After owner confirmation, include that revision with the following fields. A changed preview requires fresh review.

```json
{
  "action": "summarize",
  "confirmed": true,
  "botId": "bfe1f277-3842-443b-9411-e9c320aac6d7",
  "threadId": "7458fb35-9366-41c5-80da-d84889218214",
  "requestId": "bea0f46b-5166-4f18-b23f-c24e46818626",
  "shareAttachments": false,
  "revision": "4f33be75daee668a7d61af5a471f0b2767596293c05f21198d77cb4d64d25f1c"
}
```

When the preview includes `canAsk: true`, you can change `action` to `ask` and add a nonblank `question` of up to 2,000 UTF-16 code units. Keep the confirmation, source IDs, revision and attachment choice. This requires the `mcp:agents:agy_ask` permission in addition to the summary permissions. An older server or a bot that lacks this permission can still provide summaries. Both actions share one attempt per saved message. A different question needs a separate message.

The server reads one existing user line on the current branch. It removes internal citation metadata and attachment tags. File sharing defaults to off in the app. Only the stored uploads associated with the message can be included. External paths and duplicate files are refused. The question travels in a separate read-only file. Main binds its digest to the reviewed message and file choice and keeps the question text out of the assignment record. Second receives a fixed instruction for a text reply. This grants no commands, additional tools, file writes or external actions. A prompt cannot enforce isolation. The CLI can reach its authenticated home and network, so enforce a restrictive tool and network policy on Second before live use.

The response is HTTP 202 with an opaque `id`. Acceptance can mean queued. While Windows is online or its state is uncertain, the request waits for Second. The same paired session can use the following routes.

| Method and path | Result |
| --- | --- |
| `GET /api/agy/<id>` | Local status, optional diagnostics, cancellation or recovery state and provider token counts in `usage` when reported. A pending attempt with `recoverable: true` needs reconciliation. |
| `POST /api/agy/<id>/cancel` | Request cancellation. Poll status until cleanup is known. A lost response cannot authorize a retry. |
| `POST /api/agy/<id>/recover` | Query the original receipt, finish a pending delivery or confirm acknowledgment. No create or launch request is sent. |

A repeated submission for the same source message receives HTTP 409. Check the original status. Recovery and cancellation remain available when new AGY jobs are disabled. Restart cancels unstarted local queue entries. A pending remote attempt can require explicit recovery by the initiating session. Verify cleanup and external effects independently before clearing an unresolved execution hold.

## Ask a bot or routine to delegate

On a paired owner device, start a new direct chat message or a bot routine's saved instructions with one of these prefixes. The space after the prefix matters.

| Example | What AGY may read |
| --- | --- |
| `@AGY Draft a two-line reply declining the invitation.` | Only the text after the prefix. |
| `@AGY+files Compare the due dates in these drafts.` | That text and the uploads attached to the message or routine. |
| `@AGY+files(draft.txt,notes.md) Check the dates.` | That text and only the two named uploads. |
| `@AGY+out(reply.md) Draft a short thank-you note.` | Only the text. Return a Markdown attachment. |
| `@AGY+files(draft.txt)+out(review.md,counts.json) Review the draft and count words.` | That text and the named upload. Return two attachments. |

The prefix authorizes one answer for this request or occurrence. A compatible bot may call `delegate_agy` with no arguments. A teammate may handle text answers. Only the original bot can request return files. Main takes the original owner's text, even if the teammate supplies its own instructions. It excludes previous messages, provider context, local project folders and routine history. Every bot on the assignment path must permit the AGY tools. The prefix gives AGY no permission to change existing files, run commands, send messages or perform other external actions. Use the saved message menu for a preview before requesting a text answer.

Write names without spaces, using ASCII letters, digits, underscores, dots and hyphens. A selected upload name must match exactly one attachment, including case. A missing or ambiguous name blocks the request. The selection controls what Main sends to Second. The original bot still sees the whole message.
`+files` also requires at least one stored upload.

For `+out`, request up to ten distinct files. Each name needs a simple base of up to 80 characters beginning with a letter or digit and one extension from `.txt`, `.md`, `.csv`, `.tsv`, `.json`, `.py`, `.js`, `.ts`, `.java`, `.kt`, `.rs`, `.go`, `.sql`, `.yaml`, `.yml`, `.toml`, `.diff` or `.patch`. Main adds a text suffix to source and patch files before delivery. Use a new attachment name rather than a folder or path. Second reads outputs only from its isolated job directory. Each file must contain nonempty UTF-8 text of at most 1 MiB. Main checks byte counts and hashes, rejects malformed JSON, control characters, recognizable secrets and formula-like CSV fields, and verifies the saved copies. Missing or empty files yield a partial result with the available files. If a file fails a content check, Main withholds the set and marks the answer partial. These checks cannot establish the factual accuracy of the text. Review files before use.

### Apply a reviewed output to a shared folder

An owner can apply one completed AGY output of at most 256 KiB to one **existing** `.txt`, `.md`, `.csv` or `.json` file in a writable, text-enabled folder they selected for a connected computer. The output must come from the original bot's direct delegation and be its only returned attachment. Open the output in the conversation and use its **Apply to shared file** action. The preview shows the complete proposed text, destination and current file hash. Confirm that exact preview to dispatch one conditional whole-file replacement. Main records the attempt before dispatch, requires the original hash to match, and reads the destination hash independently afterward.

Back up the destination before confirming and close other editors of that file. This action requires a Windows desktop advertising `atomicFileReplace`; Linux, macOS and older desktops are refused. Windows stages a replacement beside the destination and checks both the result and displaced original. A concurrent local edit or folder rename can still race with the pathname replacement. An uncertain receipt prevents another AGY or phone edit and bot file-tool mutation in that selected folder; it also blocks bot terminal and screen calls on that computer. Inspect the destination and any retained backup before recovery. Local editors can still change the file. A write that the desktop provably never leased returns a conflict without keeping a pending receipt, so the owner can review and retry. Windows replacement, backup recovery and permission preservation still need qualification on a disposable Windows machine.

The file action uses `POST /api/agy/file-effects` with `eligibility`, `inspect`, `commit`, `status` and `recover` actions. `inspect` takes the completed `jobId` and `{ computerId, folderId, path }` target. `commit` also requires `confirmed: true` and the returned `baseSha256` and `revision`. `status` and `recover` take only `jobId`. Recovery reads the destination and cannot send another write. The owner must remain paired and authorized, and the selected folder must still allow text writes. This feature gives AGY no command, new-file, delete or submission access.

Confirmation needs both a successful desktop receipt and independent readback. A lost receipt remains `uncertain` even if the destination hash matches. The original desktop owner can [inspect the destination and backup](../../deploy/always-on/README.md#review-an-interrupted-file-change) and release the hold. The outcome becomes `reviewed` and the write remains unconfirmed. Neither confirmed nor reviewed jobs can repeat the write.

Save the marked prompt from a paired owner session with the intended schedule enabled to authorize scheduled runs. **Run now** also needs a paired owner session for that occurrence. For a changed schedule, destination, file set, execution limits or bot, save the marked prompt again. A paused routine needs fresh approval of the marked prompt to resume scheduled delegation. A revoked or expired authorizing session, a replaced upload or a changed source prevents delivery. Imported routines, loopback callers, webhooks, room goals, queued follow-up messages and model-written prefixes do not grant this permission.

The bot finishes its turn before AGY starts. Main waits for confirmed offline placement and shares the original time budget across the handoff. A delegated answer appears in the requesting bot's task. A teammate's answer returns to its caller, and the routine reports the outcome through its usual destination. After a restart, an identical queued handoff can resume if its execution never started. For an already dispatched handoff, Main checks the existing receipt and the saved reply without launching another job. Treat an unresolved result as uncertain and inspect that attempt before starting other work.

## Authorize one external action

Use this only with an administrator-installed integration for an exact account and destination. In a direct request or an eligible routine begin with `@AGY+act(kind,profile,revision) ` and describe the intended action. For named inputs use `@AGY+files(notes.md)+act(kind,profile,revision) `. Return files use a separate request. Only the originating bot with full access can request the action. The saved-message menu and teammate requests cannot authorize it.

For built-in [destination adapters](destinations.md) use an `adapter` object and the destination-specific files described there. Available targets include shared browser forms and messages, job portal APIs, GitHub operations, workflow dispatch, local host programs and deployment webhooks.

For a custom integration the operator installs three files under `/etc/openbot/agy-actions.d` on Main. Use a lowercase profile name beginning with a letter and up to 47 more letters, digits, hyphens or underscores. The directory and files must belong to root and exclude group and other writes. Links and set-ID executables are refused. Keep each file within 64 KiB.

- `profile.json` contains exactly `kind`, `botId`, `targetId`, `accountId`, `precondition`, `run` and `verify`. The last two are the distinct lowercase SHA-256 digests of the executable files. The revision in the owner request is the SHA-256 of the exact JSON file bytes. Review all three files before authorizing that revision.
- `profile.run` carries out one fixed operation. Bind the account, approved material, expected remote state, allowed outbound destinations and any required computer lease in the integration. Enforce target protections and use the job ID for deduplication. The supported kinds are `application`, `message`, `repository`, `commit`, `push`, `pull_request`, `merge`, `deploy`, `build`, `install`, `command` and `edit`.
- `profile.verify` independently reads the destination and emits a JSON object with `jobId`, `revision`, `state` and `receiptId`. Use `confirmed` or `absent` only with independent evidence. For an unknown outcome exit unsuccessfully. Keep the receipt ID opaque and exclude secrets.

Each executable runs as the Main service with only the job ID and revision as arguments, a minimal PATH, closed stdin, a 15-second timeout and 4 KiB output limit. Programs must finish their own cleanup. For a long job submit to a service with a durable receipt. Keep credentials inside that integration. OpenBot supplies no site-specific credentials or programs.

Second reviews the request and returns text. Only an exact `READY` answer from a complete review can trigger Main's original dispatch while authority and placement are valid. Main saves the attempt first. Recovery can check the original destination without calling the action again. An absent result is partial. An ambiguous check keeps the hold.

## Trusted callers

Use `AgyDispatcher.run(task, scope, signal)` after the parent CLI and tools have yielded or stopped. Bind a stable job ID, generation, originating user message, owner, bot, thread and authorization reference to each grant. The dispatcher acquires a shared execution permit. Supply remaining active time in `remainingMs` when handing off an existing job. A routine must include its original run ID, queue timestamp and applicable limits.

- For coordinated work supply the live coordinator claim in `task.handoff`. Bind the approved `rootId`, `assignmentId` and `attempt` in `scope.handoff`. The dispatcher checks these against the claim and checks the run ID against the original routine. It limits the CLI to the smaller of the caller’s remaining time and the shared allowance. The authority must recheck the saved assignment and attempt when recovering. The owner message API accepts no such claims. Enabling AGY alone grants no routine access.
- Resolve authorized inputs using the server's attachment containment checks. Provide a read-only stream, opaque ID, safe relative name, size, media type, SHA-256 and source revision for each. Only declared outputs in supported chat attachment formats may be returned.
- Implement `authorized(scope, phase)` using the current session, action, target, task generation and file grants. The execution permit cannot grant those permissions. For an external effect supply its authorized target and precondition and an independent read-only `verifyEffect` implementation. Return a compact confirmation or absence receipt, or return `"uncertain"`. An ambiguous result keeps the execution hold. The summary route accepts no effects.
- Main records the attempt in `runtime.db` before upload and the launch intent before sending the challenge. The dispatcher verifies returned bytes, writes replay-safe attachment IDs and commits the ordinary reply and its receipt together in `messages.db`. It then records the message ID and acknowledges only the matching result revision and digest. Keep task content, credentials, host paths and raw CLI output out of grant IDs and proof identifiers.
- Restart cancels local preparations that never reached the upload step. Main records the upload intent immediately before the first request and saves each new running or stopping revision. A restart of Second invalidates an unused launch challenge.
- On restart call `pending()` and use `recover(id)` with current authority. This can cancel a stale staged job. It cannot start one. When an acknowledgment is lost and Second has deleted the content, recovery checks the original status, digest and revision against the durable reply and its receipt on the current branch. Main reopens the saved attachments and checks their sizes and hashes against the delivery record. Missing or conflicting evidence keeps the request unresolved. Never infer permission to repeat an operation from cancellation, expiration or missing content.

## Offline tests

Run `pnpm exec vitest run --maxWorkers 1 server/agy/ server/message-db.test.ts server/commands.test.ts` with the isolated test homes. With the development dependencies, Linux user namespaces and Bubblewrap available, run the following command from the repository root to exercise the multipart exchange, sandboxed fake CLI, download, digest checks and acknowledgment. It sends a second task with a question and verifies that the question text stays out of the CLI arguments and task manifest. It uses an isolated Unix socket, an ephemeral credential and a temporary SQLite store.

```sh
AGY_TEST_SANDBOX=1 cargo test --manifest-path tools/agy-server/Cargo.toml --locked main_transport -- --ignored
```
