# Main's private AGY transport

This module is a server-side dispatch primitive. It has no public endpoint or provider registration. Instantiate `AgyClient` only on the opted-in Linux coordinator, after provisioning and obtaining an `ExecutionAdmission` with primary laptop presence. Set `OPENBOT_AGY_URL` to a literal HTTP Tailscale IP and port such as `http://100.64.0.2:8798` and `OPENBOT_AGY_TOKEN_FILE` to an absolute, service-owned private file. Use the TUN interface `tailscale0` on both hosts. Configure systemd private temporary storage with room for the largest authorized file set. Avoid memory-backed temp space on a 1 GiB host.

## Caller contract

- Call `run(task, hooks, signal)` as a standalone step after the caller's CLI and child processes have yielded or stopped. The client acquires its own slot. Give each attempt a unique stable ID and positive generation. Set `routine` for approved routine-specific limits.
- Supply trusted read-only streams from the server's attachment resolver. Each input has an opaque ID, safe relative path, byte size, SHA-256, media type, source revision, access of `read` and `open()`. Only the relative path, ID, size, digest and content cross to Second. Outputs require an explicit ID and path. Never create input streams from untrusted path strings.
- The caller implements `allowed()` using current user, task, account, source, generation, action and target permissions. The execution permit alone cannot grant those permissions. Mark revoked assignments invalid immediately.
- `reserve(ref)` must persist the receipt reference with the original request, authorization scope, action evidence, budget, generation and delivery destination before any upload. Keep this record internal. Recover only from the stored reference.
- `deliver(result)` receives verified attachments. Consume them during the callback. Import idempotently by job ID and result digest, preserve partial status and verify external effects independently. Return `"confirmed"` only after durable import and verification. Return `"uncertain"` on ambiguity. The latter retains the execution barrier for reconciliation.
- `status(ref)`, `cancel(ref)` and `recover(ref, hooks)` work even when new launches are disabled. They cannot launch a new job. Cancellation may initially return stopping. Recover after loss of a receipt or acknowledgement. Acknowledge only the exact revision. Resolve the local execution barrier separately after independently verifying cleanup and external actions. Never infer safe replay from a cancelled, failed or missing result.

## Offline tests

Run `pnpm exec vitest run server/agy/client.test.ts` for Main. With the development dependencies, Linux user namespaces and Bubblewrap available, run the following command from the repository root to exercise the actual multipart exchange, sandboxed fake CLI, download, digest checks and acknowledgement. It uses an isolated Unix socket, an ephemeral credential and a temporary SQLite store.

```sh
AGY_TEST_SANDBOX=1 cargo test --manifest-path tools/agy-server/Cargo.toml --locked main_transport -- --ignored
```
