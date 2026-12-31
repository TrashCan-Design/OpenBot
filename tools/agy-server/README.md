# Private Antigravity job service

Build on Linux with `cargo build --release --locked`. The binary reports its release with `--version` and wire version with `--protocol-version`. Run as a dedicated non-root user under systemd with `KillMode=control-group`, bounded tasks, memory and file sizes. Supply these variables through a private service configuration.

| Name | Value |
| --- | --- |
| AGY_BIND | Tailscale address on tailscale0 and port, e.g. `100.64.0.2:8798` |
| AGY_PEER_IP | Main's one allowed Tailscale address |
| AGY_TOKEN_FILE | Absolute path to a private regular file containing 32–128 URL-safe bearer characters |
| AGY_STATE_DIR | Absolute path to a private directory for receipts and work |
| AGY_HOME | Separate absolute path to the private home of the authenticated CLI |
| AGY_CLI | Absolute path to the unmodified standalone Linux executable outside the two private directories |

The machine needs Bubblewrap at `/usr/bin/bwrap` with unprivileged user namespaces enabled. Test this under the actual service account. A sandbox failure stops the job. Never grant this service elevated privileges to work around a host restriction. Log into the official CLI with the designated home. The daemon only executes one-shot jobs. It sends one structured user message over standard input and reads one final result from the CLI event stream. It embeds up to 64 KiB of complete UTF-8 inputs plus a question of up to 8 KiB. Other inputs are referenced by path and may require read permissions. The runner writes named text artifacts from structured responses. The worker can read `/work/inputs` and write `/work/outputs`. Only declared regular files are returned. The CLI has network access and access to its own authenticated home. Enforce network policy separately and grant only the task's approved effects.

## Protocol 1

Send a bearer on every request over the private tailnet. Main owns the queue, authorization and durable result import. Time fields are milliseconds and timestamps are Unix time. Every POST to `/jobs` has `version: 1` and a job ID. IDs contain 1–80 ASCII letters, digits, underscores or hyphens.

1. Send `op: create` with `job_id, generation, instructions, expires_at_ms, timeout_ms, retention_ms, inputs, outputs`. Each input is `{id,path,size,sha256}` and each output is `{id,path}`. Use JSON or multipart with a JSON `manifest` first followed by one binary field per input, named by ID in order. Supply relative paths. A matching retry returns the receipt. A different payload for the same ID conflicts. The digest is SHA-256 over compact UTF-8 JSON of the listed fields preceded by version, excluding op. Staging cannot run the CLI.
2. After rechecking the execution permit and grants, send `op: launch` with `job_id,generation,digest,challenge,expires_at_ms`, using the staged receipt and a new expiry within 30 seconds. One job may run. A restarted daemon changes unused challenges. Never retry an ambiguous launch.
3. Poll `GET /jobs/:id` or request cancellation with an empty `POST /jobs/:id/cancel`. Staged, running and stopping are nonterminal. Terminal states are completed, partial, failed, uncertain, cancelled and expired. A missing or empty requested file makes the result partial. Other nonempty requested files remain available. Check the revision, identity, result digest over `{text,outputs}`, then download each `GET /jobs/:id?part=id` and check its byte length and SHA-256. When available, terminal receipts include `usage` with `input_tokens`, `output_tokens` and optional cache, thinking and total counts. The counters survive acknowledgment. Do not add cache and thinking counts to the reported total. CLI responses are untrusted. Verify external effects separately.
4. After durable import, send `op: ack` with `job_id,revision,result_digest`. Acknowledgement and retention expiry both delete result data and advance the revision once. Expiry preserves the original result digest and leaves `acknowledged` false. A late acknowledgement receives a conflict. Reconcile the retained receipt with Main's durable reply before closing the request.
5. If the data expired after import, Main checks the job and result digests, generation, status, expiry revision, saved reply and attachment bytes before sending `op: reconcile` with `job_id,generation,digest,status,revision,result_digest`. Second accepts only a matching completed or partial receipt with expired data. It sets `acknowledged` and `reconciled` to true, advances the revision once more and returns that same receipt on a matching retry. If the reply is lost, query the original job again. Missing proof keeps the request open.

Second sweeps compact receipts every 30 seconds once seven days have passed since the later of the job's final status update and its original staging deadline. A sweep requires the result data to be gone. Retention expiry alone cannot prove delivery. Review unconfirmed jobs before maintenance and never resubmit a job to recover a missing receipt.

Limits are 256 KiB for the manifest, 64 KiB for instructions, 512 parts, 100 MiB per part and 256 MiB of files in each direction. The maximum execution time is four hours. Result retention defaults to 24 hours. A worker interrupted across a restart or a failure to prove cleanup blocks subsequent launches. After stopping the unit and independently verifying all descendants have stopped, the operator can run `agy-server --confirm-stopped JOB_ID` under the service account. The outcome stays uncertain. Reconcile effects on Main before resuming.

Once the service accepts the manifest, cancellation can interrupt the upload. It retains a cancelled receipt for matching retries and discards the partial inputs.

An upload may still be in transit when a lookup returns 404. Only when Main has recorded no launch intent for that attempt can it send `op: withdraw` with the original `job_id`, `generation`, `digest` and `expires_at_ms`. Second saves a cancellation before a delayed upload can stage, or cancels the matching upload already in progress. A different attempt or a job that has launched returns a conflict. A missing response, unsupported operation or mismatched receipt keeps Main's reservation open. Check the original job again without resubmitting its contents.

Cancellation signals the matching worker even when the service cannot access its receipt. If the request returns a storage error, check that job again after restoring storage. A failed response leaves the outcome unconfirmed. The service blocks new launches if it cannot save the worker's final state.

## Offline tests

Run `cargo test --locked` with synthetic fixtures. Set `AGY_TEST_SANDBOX=1` to additionally require actual Bubblewrap execution. With Main's development dependencies installed, run `AGY_TEST_SANDBOX=1 cargo test --locked -- --include-ignored` to include the exchange with Main over a temporary Unix socket. Tests do not use a live account.
